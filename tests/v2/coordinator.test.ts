// Stage 1 gate on the local buggy/fixed pair: the real coordinator, the real adapter, real Playwright and Chromium.
// Needs `npm ci` in adapters/playwright and an installed Chromium; skipped (and reported as skipped) otherwise.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describePlan, recoverJobs, runCase, type CoordinatorDeps } from '../../src/v2/coordinator/coordinator.js';
import { READ_LEASE_PREFIX, readProjectTool } from '../../src/v2/coordinator/readEndpoint.js';
import { openEvidenceStore } from '../../src/v2/evidence/store.js';
import { openLedger } from '../../src/v2/ledger/ledger.js';
import { ManifestSchema, type Manifest } from '../../src/v2/domain/schemas.js';
import { versions } from '../../src/v2/cli/test.js';
import { projectScope } from '../../src/v2/project.js';

const root = path.resolve('adapters/playwright');
const installed = existsSync(path.join(root, 'node_modules', '@playwright', 'test'));
const manifest: Manifest = ManifestSchema.parse(JSON.parse(readFileSync(path.join(root, 'outoforder.v2.json'), 'utf8')));
let dir: string;
let deps: CoordinatorDeps;
const lines: string[] = [];

function grant(caseId: string, m: Manifest = manifest) {
  const c = m.cases.find(x => x.id === caseId);
  if (!c) throw new Error(caseId);
  const now = Date.now();
  return { schemaVersion: 1, grantId: `grant-${caseId}`, project: m.project, caseId, planDigest: describePlan(root, m, c, versions().adapter).planDigest,
    projectScope: projectScope(realpathSync.native(root), m.project),
    origin: m.target.origin, grantedAt: new Date(now - 60_000).toISOString(), expiresAt: new Date(now + 3_600_000).toISOString() };
}
const run = (caseId: string, extra: Partial<Parameters<typeof runCase>[1]> = {}) =>
  runCase(deps, { root, manifest, caseId, requestKey: `${caseId}-${Math.random()}`, grant: grant(caseId), ...extra });

describe.skipIf(!installed)('coordinator on the local buggy/fixed pair', () => {
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'ooo-coord-'));
    deps = { ledger: openLedger(path.join(dir, 'ledger.sqlite')), store: openEvidenceStore(path.join(dir, 'evidence')), workDir: path.join(dir, 'work'),
      versions: versions(), log: l => { lines.push(l); } };
  });
  afterAll(() => {
    deps.ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('confirms the buggy case through the full protocol', async () => {
    const running = run('search-buggy');
    const scope = projectScope(realpathSync.native(root), manifest.project);
    const reader = openLedger(path.join(dir, 'ledger.sqlite'));
    let r: Awaited<typeof running>;
    try {
      const attached = () => {
        const job = reader.listJobs(manifest.project, { projectScope: scope, limit: 1 })[0];
        return job && reader.liveLease(manifest.project, job.id)?.startsWith(READ_LEASE_PREFIX) ? job : undefined;
      };
      await expect.poll(attached, { timeout: 12_000 }).toBeDefined();
      const live = attached();
      expect(live).toBeDefined();
      expect(await readProjectTool({
        project: manifest.project, projectScope: scope, manifest, inspectProject: () => [], ledger: reader, store: deps.store,
      }, 'coverage_get', { jobId: live?.id })).toMatchObject({ ok: true, data: { cases: [{ disposition: 'pending' }] } });
    } finally {
      reader.close();
      r = await running;
    }
    expect(r.verdict).toMatchObject({ disposition: 'confirmed', violatedAssertion: 'results-show-latest' });
    expect(r.verdict?.counts).toMatchObject({ native: { run: 1, valid: 1 }, control: { run: 3, valid: 3, violated: 0 }, treatment: { violated: 1 },
      sham: { run: 1, valid: 1, violated: 0 }, 'confirm-control': { run: 3, valid: 3, violated: 0 }, 'confirm-treatment': { run: 3, valid: 3, violated: 3 } });
    expect(r.job.state).toBe('completed');
    expect(deps.ledger.attempts(r.job.id)).toHaveLength(12);
    expect((await deps.store.listAttempts(r.job.id)).attempts).toHaveLength(12);
    expect(deps.ledger.leaseState(manifest.project)).toBe('free');
  }, 300_000);

  it('finds no violation on the fixed case in fix-verification mode, without a sham', async () => {
    const r = await run('search-fixed', { verifyFix: true });
    expect(r.verdict).toMatchObject({ disposition: 'no-violation-observed', stoppedAt: 'confirmed' });
    expect(r.verdict?.counts['confirm-treatment']).toEqual({ run: 3, valid: 3, violated: 0 });
    expect(r.verdict?.counts.sham.run).toBe(0);
  }, 300_000);

  it('refuses without an approval, and runs nothing', async () => {
    const r = await run('search-buggy', { grant: null });
    expect(r.verdict).toMatchObject({ disposition: 'inconclusive', code: 'TARGET_NOT_AUTHORIZED', stoppedAt: 'supported', attemptIds: [] });
    expect(deps.ledger.attempts(r.job.id)).toHaveLength(0);
  });

  it('refuses an approval for another plan', async () => {
    const r = await run('search-buggy', { grant: { ...grant('search-buggy'), planDigest: 'f'.repeat(64) } });
    expect(r.verdict?.code).toBe('TARGET_NOT_AUTHORIZED');
  });

  it('reports a test title that selects nothing as TEST_NOT_FOUND', async () => {
    const m = structuredClone(manifest);
    (m.cases[0] as Manifest['cases'][number]).test.title = 'no such test';
    const r = await runCase(deps, { root, manifest: m, caseId: 'search-buggy', requestKey: 'missing-title', grant: grant('search-buggy', m) });
    expect(r.verdict).toMatchObject({ code: 'TEST_NOT_FOUND', stoppedAt: 'reached' });
  }, 60_000);

  it('returns the existing job for a repeated request key', async () => {
    const first = await run('search-buggy', { grant: null, requestKey: 'same-key' });
    const again = await run('search-buggy', { grant: null, requestKey: 'same-key' });
    expect(again).toMatchObject({ created: false, job: { id: first.job.id } });
  });

  it('stops within seconds when the job is cancelled from another process (the ledger)', async () => {
    let cancelledAt = 0;
    const log = deps.log;
    deps.log = l => {
      if (l.includes('native') && !cancelledAt) {
        const job = deps.ledger.listJobs(manifest.project, { limit: 1 })[0];
        if (job) { deps.ledger.transition(job.id, 'cancelled', 'test'); cancelledAt = Date.now(); }
      }
    };
    try {
      const r = await run('search-buggy');
      expect(Date.now() - cancelledAt).toBeLessThan(10_000);
      expect(r.job.state).toBe('cancelled');
      expect(r.verdict).toMatchObject({ disposition: 'inconclusive', code: 'JOB_CANCELLED' });
      expect(deps.ledger.leaseState(manifest.project)).toBe('free');
    } finally { deps.log = log; }
  }, 120_000);

  it('stops within seconds on an abort signal (Ctrl+C)', async () => {
    const abort = new AbortController();
    let abortedAt = 0;
    const log = deps.log;
    deps.log = l => { if (l.includes('control') && !abortedAt) { abortedAt = Date.now(); abort.abort(); } };
    try {
      const r = await run('search-buggy', { signal: abort.signal });
      expect(Date.now() - abortedAt).toBeLessThan(10_000);
      expect(r.verdict?.code).toBe('JOB_CANCELLED');
    } finally { deps.log = log; }
  }, 120_000);

  it('has nothing to recover after clean runs', async () => {
    expect(await recoverJobs(deps)).toEqual([]);
  });
});
