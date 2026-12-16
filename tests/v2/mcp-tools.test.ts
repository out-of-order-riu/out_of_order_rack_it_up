import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describePlan, runCase } from '../../src/v2/coordinator/coordinator.js';
import type { Attempt, Case, Manifest } from '../../src/v2/domain/schemas.js';
import { openEvidenceStore, type EvidenceStore } from '../../src/v2/evidence/store.js';
import { openLedger, type Ledger } from '../../src/v2/ledger/ledger.js';
import { callTool, TOOLS, type ToolContext } from '../../src/v2/mcp/tools.js';
import { bindProject } from '../../src/v2/mcp/project.js';
import { grantFile } from '../../src/v2/project.js';
import { fullRun, kase } from './fixtures.js';
import { runJob, seeded, seededCase, seedReadFixture, SECRETS, unlock } from './read-fixture.js';

let dir: string;
let ledger: Ledger;
let store: EvidenceStore;
let ctx: ToolContext;
let ids = 0;
const versions = { adapter: '0.1.0', adapterRunnerRange: '1.65.2', outoforder: '1.0.0' };

async function writeProject(root: string, c = seededCase) {
  const runner = path.join(root, 'node_modules', '@playwright', 'test');
  const config = path.join(root, 'playwright.config.cjs');
  const manifest = path.join(root, 'outoforder.v2.json');
  const marker = path.join(root, 'executed');
  const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed');\n`;
  const contents: Manifest = { schemaVersion: 1, project: 'mealie', target: { origin: 'http://127.0.0.1:9919' }, cases: [c] };
  await mkdir(runner, { recursive: true });
  await mkdir(path.dirname(path.join(root, c.test.file)), { recursive: true });
  await writeFile(path.join(root, c.test.file), script);
  await writeFile(config, script);
  await writeFile(path.join(runner, 'cli.js'), script);
  await writeFile(path.join(runner, 'package.json'), JSON.stringify({ name: '@playwright/test', version: versions.adapterRunnerRange }));
  await writeFile(manifest, JSON.stringify(contents));
  return { manifest, contents, runner, config, marker, bound: bindProject(manifest, dir, versions) };
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ooo-mcp-'));
  ledger = openLedger(path.join(dir, 'ledger.sqlite'), { now: () => 1_765_000_000_000, newId: () => `job-${String(++ids).padStart(8, '0')}` });
  store = openEvidenceStore(path.join(dir, 'evidence'));
  const { bound } = await writeProject(path.join(dir, 'project'));
  ctx = { ...bound, ledger, store };
});
afterEach(async () => {
  ledger.close();
  await unlock(dir);
  await rm(dir, { recursive: true, force: true });
});

describe('read-only MCP tools', () => {
  it('no tool output contains any seeded secret', async () => {
    const { job, attempts } = await runJob(ctx, seededCase, seeded(), 'k1');
    const second = await runJob(ctx, seededCase, seeded(), 'k2');
    const calls: [string, unknown][] = [
      ['workflow_list', {}], ['workflow_validate', {}], ['run_list', {}], ['coverage_get', { jobId: job.id }],
      ['findings_list', { jobId: job.id }], ['finding_get', { jobId: job.id, caseId: seededCase.id }],
      ['evidence_get', { jobId: job.id, attemptId: (attempts[4] as Attempt).attemptId }],
      ['runs_compare', { before: job.id, after: second.job.id }], ['project_doctor', {}],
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
    const { job } = await runJob(ctx, seededCase, seeded(), 'k1');
    const res = await callTool(ctx, 'findings_list', { jobId: job.id });
    expect(res).toEqual({ ok: true, data: { confirmed: [{ caseId: seededCase.id, violatedAssertion: 'results-show-latest' }], unscored: [] } });
    const cov = await callTool(ctx, 'coverage_get', { jobId: job.id });
    expect(cov.ok && (cov.data as { funnel: { stages: { confirmed: number } } }).funnel.stages.confirmed).toBe(1);
  });

  it('does not show other projects\' jobs, and does not say whether they exist', async () => {
    const other = await runJob({ ...ctx, project: 'other-project' }, seededCase, seeded(), 'k1');
    expect(await callTool(ctx, 'coverage_get', { jobId: other.job.id })).toMatchObject({ ok: false, error: { code: 'not-found' } });
    expect(await callTool(ctx, 'coverage_get', { jobId: 'job-99999999' })).toMatchObject({ ok: false, error: { code: 'not-found' } });
    expect(await callTool(ctx, 'run_list', {})).toMatchObject({ ok: true, data: { jobs: [] } });
  });

  it('rejects anything but opaque IDs and bounded integers, without echoing the input', async () => {
    for (const [name, input] of [
      ['coverage_get', { jobId: 'http://127.0.0.1:9919/admin' }],
      ['coverage_get', { jobId: '../../etc/passwd' }],
      ['coverage_get', { jobId: 'job-00000001', path: 'C:\\Users\\alice' }],
      ['run_list', { limit: 10_000 }],
      ['project_doctor', { target: 'http://127.0.0.1:9919/admin' }],
      ['project_doctor', null],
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
    const { job } = await runJob(ctx, kase, fullRun(), 'k1');
    const changed: Case = { ...kase, assertions: ['something-else'] };
    const rerun = await runJob(ctx, changed, fullRun().map(a => ({ ...a, test: { ...a.test, assertions: [{ id: 'something-else', status: a.test.assertions[0]?.status ?? 'passed' }] } })), 'k2');
    const res = await callTool(ctx, 'runs_compare', { before: job.id, after: rerun.job.id });
    expect(res).toMatchObject({ ok: true, data: { comparisons: [{ caseId: kase.id, status: 'unevaluable' }] } });
  });

  it('flags an invalid manifest instead of guessing', async () => {
    const bad = { ...ctx, manifest: { schemaVersion: 1, project: 'mealie', target: { origin: 'http://127.0.0.1:9919' }, cases: [{ id: 'X Bad' }] } };
    const v = await callTool(bad, 'workflow_validate', {});
    expect(v).toMatchObject({ ok: true, data: { valid: false } });
    expect(await callTool(bad, 'workflow_list', {})).toMatchObject({ ok: false, error: { code: 'manifest-invalid' } });
  });

  it('keeps tied pages scoped and stops at the exact last page', async () => {
    const fixture = await seedReadFixture(ctx);
    const expected = Object.entries(fixture).filter(([name]) => name !== 'foreign').map(([, run]) => run.job.id).sort().reverse();
    const seen: string[] = [];
    let cursor: unknown;
    for (let i = 0; i < 3; i++) {
      const page = await callTool(ctx, 'run_list', { limit: 3, cursor });
      expect(page.ok).toBe(true);
      if (!page.ok) throw new Error('run list failed');
      seen.push(...(page.data.jobs as { jobId: string }[]).map(j => j.jobId));
      cursor = page.data.nextCursor;
    }
    expect(seen).toEqual(expected);
    expect(cursor).toBeNull();
    expect(await callTool(ctx, 'run_list', { limit: 1 })).toMatchObject({ ok: true, data: { jobs: [{ jobId: expected[0] }] } });
    expect(await callTool(ctx, 'run_list', { limit: 50 })).toMatchObject({ ok: true, data: { nextCursor: null } });
  });

  it('requires intact matched trials and treats foreign IDs like missing IDs', async () => {
    const fixture = await seedReadFixture(ctx);
    const before = fixture.confirmed.job.id;
    const compare = (after: string) => callTool(ctx, 'runs_compare', { before, after });
    expect(await compare(fixture.fixed.job.id)).toMatchObject({ data: { comparisons: [{ status: 'absent' }] } });
    expect(await compare(before)).toMatchObject({ data: { comparisons: [{ status: 'persistent' }] } });
    expect(await callTool(ctx, 'runs_compare', { before: fixture.fixed.job.id, after: before })).toMatchObject({ data: { comparisons: [{ status: 'new' }] } });
    for (const name of ['changed', 'invalid', 'pending', 'interrupted', 'missing', 'malformed', 'legacy'] as const) {
      expect(await compare(fixture[name].job.id), name).toMatchObject({ data: { comparisons: [{ status: 'unevaluable' }] } });
    }
    const missingId = 'job-99999999';
    expect(await compare(fixture.foreign.job.id)).toEqual(await compare(missingId));
    const evidence = (attemptId: string) => callTool(ctx, 'evidence_get', { jobId: before, attemptId });
    const foreignAttempt = fixture.fixed.attempts[0];
    const malformedAttempt = fixture.malformed.attempts.at(-1);
    assert(foreignAttempt && malformedAttempt);
    expect(await evidence(foreignAttempt.attemptId)).toEqual(await evidence('attempt-9999'));
    const malformed = await callTool(ctx, 'evidence_get', { jobId: fixture.malformed.job.id, attemptId: malformedAttempt.attemptId });
    expect(malformed).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const badManifest = {
      ...ctx, manifest: { project: ctx.project, 'private-malformed-field': 'hunter2' },
    };
    const validation = await callTool(badManifest, 'workflow_validate', {});
    expect(validation).toMatchObject({ ok: true, data: { valid: false } });
    for (const secret of SECRETS) expect(JSON.stringify({ malformed, validation })).not.toContain(secret);
  });
});

describe('static project doctor', () => {
  it('matches the coordinator digest and reads grant state without executing project code', async () => {
    const root = path.join(dir, 'doctor');
    const c = { ...seededCase, fixture: { reset: ['node', 'playwright.config.cjs'], ready: ['node', 'playwright.config.cjs'], cleanup: ['node', 'playwright.config.cjs'] } };
    const { bound, config, contents, marker } = await writeProject(root, c);
    const doctor = () => callTool({ ...ctx, ...bound }, 'project_doctor', {});
    const plan = describePlan(root, contents, c, versions.adapter);
    expect(plan.located.ok).toBe(true);
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      expect(await doctor()).toMatchObject({ ok: true, data: {
        schemaVersion: 1, project: 'mealie', manifestValid: true, staticValid: true, runtime: 'compatible',
        chromium: 'unchecked', testSelection: 'unchecked', fixtureReadiness: 'unchecked',
        supportedSchedules: ['native', 'forward', 'reverse', 'sham'],
        cases: [{ caseId: c.id, supportCode: null, runner: 'compatible', missingContracts: [], planDigest: plan.planDigest, grant: 'missing' }],
      } });
      const file = grantFile(dir, bound.project, bound.projectScope, c.id);
      await mkdir(path.dirname(file), { recursive: true });
      const now = Date.now();
      const grant = { schemaVersion: 1, grantId: 'grant-doctor', project: bound.project, projectScope: bound.projectScope, caseId: c.id, planDigest: plan.planDigest, origin: contents.target.origin };
      await writeFile(file, JSON.stringify({ ...grant, grantedAt: new Date(now - 2000), expiresAt: new Date(now - 1000) }));
      expect(await doctor()).toMatchObject({ data: { cases: [{ grant: 'expired' }] } });
      const active = JSON.stringify({ ...grant, grantedAt: new Date(now - 1000), expiresAt: new Date(now + 3600_000) });
      await writeFile(file, active);
      expect(await doctor()).toMatchObject({ data: { cases: [{ grant: 'valid' }] } });
      await writeFile(config, '// changed');
      expect(await doctor()).toMatchObject({ data: { cases: [{ grant: 'plan-changed' }] } });
      expect(await readFile(file, 'utf8')).toBe(active);
      await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(fetch).not.toHaveBeenCalled();
      expect(ledger.listJobs(bound.project)).toEqual([]);
    } finally { fetch.mockRestore(); }
  });

  it('keeps jobs and grants distinct for identical manifests in different roots under one home', async () => {
    const root = path.join(dir, 'project');
    const a = await writeProject(root);
    const otherRoot = path.join(dir, 'other');
    const b = await writeProject(otherRoot);
    // Use identical bytes so the plan digest alone cannot distinguish these checkouts.
    for (const relative of [seededCase.test.file, 'playwright.config.cjs']) {
      await writeFile(path.join(otherRoot, relative), await readFile(path.join(root, relative)));
    }
    const deps = { ledger, store, workDir: path.join(dir, 'work'), versions };
    const planDigest = describePlan(root, a.contents, seededCase, versions.adapter).planDigest;
    const request = { manifest: a.contents, caseId: seededCase.id, requestKey: 'same-key' };
    const first = await runCase(deps, { ...request, root, grant: null });
    const grant = { schemaVersion: 1, grantId: 'grant-first', project: a.bound.project, projectScope: a.bound.projectScope,
      caseId: seededCase.id, planDigest, origin: a.contents.target.origin,
      grantedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() };
    const second = await runCase(deps, { ...request, root: otherRoot, grant });
    expect(second).toMatchObject({ created: true, verdict: { code: 'TARGET_NOT_AUTHORIZED', attemptIds: [] } });
    expect(second.job.planDigest).toBe(first.job.planDigest);
    const legacy = ledger.createJob({ project: a.bound.project, requestKey: request.requestKey, planDigest }).job;
    const other = { ...ctx, ...b.bound };
    expect(await callTool(other, 'run_list', {})).toMatchObject({ data: { jobs: [{ jobId: second.job.id }] } });
    for (const id of [first.job.id, legacy.id]) {
      expect(await callTool(other, 'coverage_get', { jobId: id })).toEqual(await callTool(other, 'coverage_get', { jobId: 'job-missing' }));
      expect(await callTool(other, 'runs_compare', { before: second.job.id, after: id })).toMatchObject({ error: { code: 'not-found' } });
    }
    const original = grantFile(dir, a.bound.project, a.bound.projectScope, seededCase.id);
    await mkdir(path.dirname(original), { recursive: true });
    await writeFile(original, JSON.stringify(grant));
    expect(await callTool({ ...ctx, ...a.bound }, 'project_doctor', {})).toMatchObject({ data: { cases: [{ grant: 'valid' }] } });
    expect(await callTool(other, 'project_doctor', {})).toMatchObject({ data: { cases: [{ grant: 'missing' }] } });
    const copied = grantFile(dir, b.bound.project, b.bound.projectScope, seededCase.id);
    await mkdir(path.dirname(copied), { recursive: true });
    await writeFile(copied, JSON.stringify(grant));
    expect(await callTool(other, 'project_doctor', {})).toMatchObject({ data: { cases: [{ grant: 'wrong-project' }] } });
    const { projectScope: _unbound, ...legacyGrant } = grant;
    await writeFile(copied, JSON.stringify(legacyGrant));
    expect(await callTool(other, 'project_doctor', {})).toMatchObject({ data: { cases: [{ grant: 'wrong-project' }] } });
  });

  it('fails safely for invalid manifests, unavailable inputs and an unsupported runner', async () => {
    const root = path.join(dir, 'project');
    const { bound, contents, runner } = await writeProject(root);
    const doctor = (manifest: unknown = bound.manifest) => callTool({ ...ctx, ...bound, manifest }, 'project_doctor', {});
    for (const manifest of [{ ...contents, cases: [] }, { ...contents, project: 'wrong-project' }]) {
      const result = await doctor(manifest);
      expect(result).toMatchObject({ data: { manifestValid: false, staticValid: false, code: 'MANIFEST_INVALID', cases: [] } });
      expect(JSON.stringify(result)).not.toContain('wrong-project');
    }
    expect(await doctor({ ...contents, target: { origin: 'https://private.example' } })).toMatchObject({
      data: { staticValid: false, cases: [{ code: 'TARGET_NOT_AUTHORIZED', planDigest: null, grant: 'unchecked' }] },
    });
    await writeFile(path.join(runner, 'package.json'), JSON.stringify({ name: '@playwright/test', version: 'v3.31.0-private-rev' }));
    const unsupported = await doctor();
    expect(unsupported).toMatchObject({ data: { staticValid: false, cases: [{ code: 'UNSUPPORTED_RUNNER', runner: 'unsupported', planDigest: null, grant: 'unchecked' }] } });
    expect(JSON.stringify(unsupported)).not.toContain('v3.31.0-private-rev');
    await writeFile(path.join(runner, 'package.json'), JSON.stringify({
      name: '@playwright/test', version: versions.adapterRunnerRange, exports: { './package.json': './another-file.json' },
    }));
    expect(await doctor()).toMatchObject({ data: { cases: [{ code: 'UNSUPPORTED_RUNNER', planDigest: null }] } });
    await rm(path.join(root, seededCase.test.file));
    expect(await doctor()).toMatchObject({ data: { cases: [{ code: 'TEST_NOT_FOUND', missingContracts: ['test-file'], planDigest: null, grant: 'unchecked' }] } });
    await writeFile(path.join(root, seededCase.test.file), Buffer.alloc(1024 * 1024 + 1));
    expect(await doctor()).toMatchObject({ data: { cases: [{ code: 'TEST_NOT_FOUND', planDigest: null }] } });
  });

  it('refuses outside test, config and package inputs through symlinks or junctions', async () => {
    const root = path.join(dir, 'project');
    const { bound, runner } = await writeProject(root);
    const doctor = () => callTool({ ...ctx, ...bound }, 'project_doctor', {});
    const outside = path.join(dir, 'outside');
    await mkdir(outside);
    const link = path.join(root, 'tests');
    const own = path.join(root, 'tests-own');
    await rename(link, own);
    await mkdir(path.join(outside, 'private'));
    await writeFile(path.join(outside, 'private', 'alice.spec.ts'), 'outside-private');
    await symlink(outside, link, 'junction');
    expect(await doctor()).toMatchObject({ data: { cases: [{ code: 'TEST_NOT_FOUND', planDigest: null }] } });
    await rm(link);
    // The test resolves inside, but its logical ancestor's config resolves outside.
    await rm(path.join(outside, 'private'), { recursive: true });
    await symlink(path.join(own, 'private'), path.join(outside, 'private'), 'junction');
    await writeFile(path.join(outside, 'playwright.config.cjs'), 'outside-private');
    await symlink(outside, link, 'junction');
    expect(await doctor()).toMatchObject({ data: { cases: [{ missingContracts: ['runner-config'], planDigest: null }] } });
    await rm(link);
    await rename(own, link);
    await rm(runner, { recursive: true });
    await writeFile(path.join(outside, 'package.json'), JSON.stringify({ name: '@playwright/test', version: versions.adapterRunnerRange }));
    await writeFile(path.join(outside, 'cli.js'), '');
    await symlink(outside, runner, 'junction');
    expect(await doctor()).toMatchObject({ data: { cases: [{ missingContracts: ['playwright-test'], planDigest: null }] } });
  });

  it('bounds the largest doctor report and refuses an oversized manifest before parsing it', async () => {
    const root = path.join(dir, 'project');
    const { manifest, contents } = await writeProject(root);
    const cases = Array.from({ length: 100 }, (_, i) => ({ ...seededCase, id: 'c'.repeat(61) + String(i).padStart(2, '0') }));
    await writeFile(manifest, JSON.stringify({ ...contents, cases }));
    const result = await callTool({ ...ctx, ...bindProject(manifest, dir, versions) }, 'project_doctor', {});
    expect(result).toMatchObject({ ok: true, data: { staticValid: true } });
    expect(result.ok && result.data.cases).toHaveLength(100);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(64 * 1024);
    await writeFile(manifest, Buffer.alloc(1024 * 1024 + 1));
    expect(() => bindProject(manifest, dir, versions)).toThrow('exceeds inspection budget');
  });
});
