import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { adjudicateCase } from '../../src/v2/domain/adjudicate.js';
import type { Attempt, Case } from '../../src/v2/domain/schemas.js';
import { openEvidenceStore, type EvidenceStore } from '../../src/v2/evidence/store.js';
import { openLedger, type Ledger } from '../../src/v2/ledger/ledger.js';
import { callTool, TOOLS, type ToolContext } from '../../src/v2/mcp/tools.js';
import { DIGEST, fullRun, kase } from './fixtures.js';

const SECRETS = ['alice@example.com', 'Bearer abcdef123456', 'hunter2', 'apple-secret-query', 'v3.31.0-private-rev',
  'reset-secret-cmd', '/api/users/alice-private', 'C:\\Users\\alice', 'sk_live_ABCDEFGH12345'];

const seededCase: Case = {
  ...kase,
  test: { file: 'tests/private/alice.spec.ts', title: 'search alice@example.com Bearer abcdef123456' },
  operations: [
    { ...(kase.operations[0] as Case['operations'][number]), query: { search: 'apple-secret-query' } },
    kase.operations[1] as Case['operations'][number],
  ],
  fixture: { reset: ['reset-secret-cmd', 'password=hunter2'], ready: ['ready'], cleanup: ['cleanup'] },
};

let dir: string;
let ledger: Ledger;
let store: EvidenceStore;
let ctx: ToolContext;
let ids = 0;

async function unlock(d: string) {
  for (const e of await readdir(d, { withFileTypes: true })) {
    const full = path.join(d, e.name);
    if (e.isDirectory()) await unlock(full); else await chmod(full, 0o644);
  }
}

/** Run a whole job into the ledger and store: the case snapshot, every attempt, then the verdict. */
async function runJob(c: Case, attempts: Attempt[], requestKey: string, project = 'mealie') {
  const { job } = ledger.createJob({ project, planDigest: DIGEST, requestKey });
  await store.writeCase(job.id, c);
  ledger.transition(job.id, 'preparing');
  const own = attempts.map(a => ({ ...a, jobId: job.id, caseId: c.id, attemptId: `${a.attemptId}-${requestKey}` }));
  for (const [i, a] of own.entries()) {
    for (const e of a.eventLog.events) e.attemptId = a.attemptId;
    await store.writeAttempt(a, { sequence: i, source: { revision: null, dirtyDigest: null }, versions: { outoforder: '2', node: '24', runner: '1.65.2', browser: 'chromium', adapter: '0' }, seed: null });
    ledger.recordAttempt({ jobId: job.id, attemptId: a.attemptId, caseId: c.id, role: a.role, sequence: i });
  }
  ledger.transition(job.id, 'finalizing');
  ledger.transition(job.id, 'completed');
  const verdict = adjudicateCase({ jobId: job.id, planDigest: DIGEST, case: c, attempts: own, end: 'completed' });
  await store.writeVerdict(verdict);
  ledger.recordVerdict(verdict);
  return { job, verdict, attempts: own };
}

function seeded(): Attempt[] {
  return fullRun().map(a => {
    a.fixture.revision = 'v3.31.0-private-rev';
    for (const e of a.eventLog.events) if (e.type === 'request') e.path = '/api/users/alice-private';
    return a;
  });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ooo-mcp-'));
  ledger = openLedger(path.join(dir, 'ledger.sqlite'), { newId: () => `job-${String(++ids).padStart(8, '0')}` });
  store = openEvidenceStore(path.join(dir, 'evidence'));
  ctx = { project: 'mealie', manifest: { schemaVersion: 1, project: 'mealie', target: { origin: 'http://127.0.0.1:9919' }, cases: [seededCase] }, ledger, store };
});
afterEach(async () => {
  ledger.close();
  await unlock(dir);
  await rm(dir, { recursive: true, force: true });
});

describe('read-only MCP tools', () => {
  it('no tool output contains any seeded secret', async () => {
    const { job, attempts } = await runJob(seededCase, seeded(), 'k1');
    const second = await runJob(seededCase, seeded(), 'k2');
    const calls: [string, unknown][] = [
      ['workflow_list', {}], ['workflow_validate', {}], ['run_list', {}], ['coverage_get', { jobId: job.id }],
      ['findings_list', { jobId: job.id }], ['finding_get', { jobId: job.id, caseId: seededCase.id }],
      ['evidence_get', { jobId: job.id, attemptId: (attempts[4] as Attempt).attemptId }],
      ['runs_compare', { before: job.id, after: second.job.id }],
    ];
    expect(calls.map(([n]) => n).sort()).toEqual(Object.keys(TOOLS).sort());
    for (const [name, input] of calls) {
      const res = await callTool(ctx, name, input);
      expect(res.ok, name).toBe(true);
      const json = JSON.stringify(res);
      for (const secret of SECRETS) expect(json, `${name} leaks ${secret}`).not.toContain(secret);
    }
  });

  it('reports the confirmed finding separately from unscored outcomes', async () => {
    const { job } = await runJob(seededCase, seeded(), 'k1');
    const res = await callTool(ctx, 'findings_list', { jobId: job.id });
    expect(res).toEqual({ ok: true, data: { confirmed: [{ caseId: seededCase.id, violatedAssertion: 'results-show-latest' }], unscored: [] } });
    const cov = await callTool(ctx, 'coverage_get', { jobId: job.id });
    expect(cov.ok && (cov.data as { funnel: { stages: { confirmed: number } } }).funnel.stages.confirmed).toBe(1);
  });

  it('does not show other projects\' jobs, and does not say whether they exist', async () => {
    const other = await runJob(seededCase, seeded(), 'k1', 'other-project');
    expect(await callTool(ctx, 'coverage_get', { jobId: other.job.id })).toMatchObject({ ok: false, error: { code: 'not-found' } });
    expect(await callTool(ctx, 'coverage_get', { jobId: 'job-99999999' })).toMatchObject({ ok: false, error: { code: 'not-found' } });
    expect((await callTool(ctx, 'run_list', {}) as { data: { jobs: unknown[] } }).data.jobs).toEqual([]);
  });

  it('rejects anything but opaque IDs and bounded integers, without echoing the input', async () => {
    for (const [name, input] of [
      ['coverage_get', { jobId: 'http://127.0.0.1:9919/admin' }],
      ['coverage_get', { jobId: '../../etc/passwd' }],
      ['coverage_get', { jobId: 'job-00000001', path: 'C:\\Users\\alice' }],
      ['run_list', { limit: 10_000 }],
      ['finding_get', { jobId: 'job-00000001', caseId: 'Robert\'); DROP TABLE jobs;--' }],
    ] as const) {
      const res = await callTool(ctx, name, input);
      expect(res).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
      expect(JSON.stringify(res)).not.toMatch(/127\.0\.0\.1|passwd|alice|DROP/);
    }
    expect(await callTool(ctx, 'run_start', {})).toMatchObject({ ok: false, error: { code: 'not-found' } });
    expect(await callTool(ctx, '__proto__', {})).toMatchObject({ ok: false, error: { code: 'not-found' } });
  });

  it('compares runs using the case each job actually ran, so a changed assertion is unevaluable', async () => {
    const { job } = await runJob(kase, fullRun(), 'k1');
    const changed: Case = { ...kase, assertions: ['something-else'] };
    const rerun = await runJob(changed, fullRun().map(a => ({ ...a, test: { ...a.test, assertions: [{ id: 'something-else', status: a.test.assertions[0]?.status ?? 'passed' }] } })), 'k2');
    const res = await callTool(ctx, 'runs_compare', { before: job.id, after: rerun.job.id });
    expect(res).toMatchObject({ ok: true, data: { comparisons: [{ caseId: kase.id, status: 'unevaluable' }] } });
  });

  it('flags an invalid manifest instead of guessing', async () => {
    const bad = { ...ctx, manifest: { schemaVersion: 1, project: 'mealie', target: { origin: 'http://127.0.0.1:9919' }, cases: [{ id: 'X Bad' }] } };
    const v = await callTool(bad, 'workflow_validate', {});
    expect(v).toMatchObject({ ok: true, data: { valid: false } });
    expect(await callTool(bad, 'workflow_list', {})).toMatchObject({ ok: false, error: { code: 'manifest-invalid' } });
  });
});
