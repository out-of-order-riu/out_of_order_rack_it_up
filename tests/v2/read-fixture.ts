import assert from 'node:assert/strict';
import { chmod, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { adjudicateCase } from '../../src/v2/domain/adjudicate.js';
import type { Attempt, Case } from '../../src/v2/domain/schemas.js';
import type { EvidenceStore } from '../../src/v2/evidence/store.js';
import type { Ledger } from '../../src/v2/ledger/ledger.js';
import { attempt, DIGEST, fixedRun, fullRun, kase } from './fixtures.js';

export const SECRETS = [
  'alice@example.com', 'Bearer abcdef123456', 'hunter2', 'apple-secret-query', 'v3.31.0-private-rev',
  'reset-secret-cmd', '/api/users/alice-private', 'C:\\Users\\alice', 'sk_live_ABCDEFGH12345',
  'private title phrase', 'private observation phrase', 'private-malformed-field',
];

const [earlier, later] = kase.operations;
assert(earlier && later);
export const seededCase: Case = {
  ...kase,
  test: { file: 'tests/private/alice.spec.ts', title: 'private title phrase alice@example.com Bearer abcdef123456' },
  operations: [
    { ...earlier, path: '/api/users/alice-private', query: { search: 'apple-secret-query' } },
    later,
  ],
  fixture: { reset: ['reset-secret-cmd', 'password=hunter2'], ready: ['ready'], cleanup: ['cleanup'] },
};

export function seeded(attempts = fullRun()) {
  return attempts.map(a => {
    a.fixture.revision = 'v3.31.0-private-rev';
    for (const e of a.eventLog.events) if (e.type === 'request') e.path = '/api/users/alice-private';
    return a;
  });
}

export async function unlock(dir: string) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await unlock(full);
    else if (!entry.isSymbolicLink()) await chmod(full, 0o644);
  }
}

type FixtureContext = { ledger: Ledger; store: EvidenceStore; project: string; projectScope: string };

export async function runJob({ ledger, store, project, projectScope }: FixtureContext, snapshot: Case, attempts: Attempt[], requestKey: string, options: {
  end?: 'completed' | 'interrupted' | 'queued';
  verifyFix?: boolean;
} = {}) {
  const { job } = ledger.createJob({ project, projectScope, planDigest: DIGEST, requestKey });
  await store.writeCase(job.id, snapshot);
  if (options.end === 'queued') return { job, attempts: [] };
  ledger.transition(job.id, 'preparing');
  const own = attempts.map(a => ({ ...a, jobId: job.id, caseId: snapshot.id }));
  const end = options.end ?? 'completed';
  if (end === 'interrupted') ledger.transition(job.id, end);
  for (const [i, a] of own.entries()) {
    await store.writeAttempt(a, { sequence: i, source: { revision: null, dirtyDigest: null }, versions: { outoforder: '2', node: '24', runner: '1.65.2', browser: 'chromium', adapter: '0' }, seed: null });
    if (end === 'completed') ledger.recordAttempt({ jobId: job.id, attemptId: a.attemptId, caseId: snapshot.id, role: a.role, sequence: i });
  }
  if (end === 'completed') ledger.transition(job.id, 'finalizing');
  const verdict = adjudicateCase({ jobId: job.id, planDigest: DIGEST, case: snapshot, attempts: own, end, ...(options.verifyFix ? { verifyFix: true } : {}) });
  if (verdict.evidence) verdict.evidence.observation = 'private observation phrase at C:\\Users\\alice with sk_live_ABCDEFGH12345';
  await store.writeVerdict(verdict);
  ledger.recordVerdict(verdict);
  if (end === 'completed') ledger.transition(job.id, 'completed');
  return { job, verdict, attempts: own };
}

export async function seedReadFixture(ctx: FixtureContext) {
  const confirmed = await runJob(ctx, seededCase, seeded(), 'confirmed');
  const fixed = await runJob(ctx, seededCase, seeded(fixedRun()), 'fixed', { verifyFix: true });
  const changedCase = { ...seededCase, assertions: ['changed-assertion'] };
  const changed = await runJob(ctx, changedCase, seeded(fixedRun()).map(a => ({
    ...a, test: { ...a.test, assertions: [{ id: 'changed-assertion', status: 'passed' }] },
  })), 'changed', { verifyFix: true });
  const invalid = await runJob(ctx, seededCase, seeded([attempt('native'), attempt('control', {
    tweak: (_events, a) => { a.eventLog.status = 'invalid'; },
  })]), 'invalid');
  const pending = await runJob(ctx, seededCase, [], 'pending', { end: 'queued' });
  const interrupted = await runJob(ctx, seededCase, seeded([attempt('native')]), 'interrupted', { end: 'interrupted' });
  const missing = await runJob(ctx, seededCase, seeded(fixedRun()), 'missing', { verifyFix: true });
  const malformed = await runJob(ctx, seededCase, seeded(fixedRun()), 'malformed', { verifyFix: true });
  const foreign = await runJob({ ...ctx, project: 'other-project' }, seededCase, seeded(), 'foreign');
  const legacy = await runJob(ctx, seededCase, seeded(fixedRun()), 'legacy', { verifyFix: true });
  const directory = (job: string) => path.join(ctx.store.root, 'jobs', job);
  const missingAttempt = missing.attempts.at(-1);
  const malformedAttempt = malformed.attempts.at(-1);
  assert(missingAttempt && malformedAttempt);
  const malformedFile = path.join(directory(malformed.job.id), 'attempts', malformedAttempt.attemptId, 'manifest.json');
  const legacySnapshot = path.join(directory(legacy.job.id), 'cases', `${seededCase.id}.json`);
  await unlock(directory(missing.job.id));
  await rm(path.join(directory(missing.job.id), 'attempts', missingAttempt.attemptId), { recursive: true });
  await chmod(malformedFile, 0o644);
  await writeFile(malformedFile, '{"private-malformed-field":');
  await chmod(legacySnapshot, 0o644);
  await rm(legacySnapshot);
  return { confirmed, fixed, changed, invalid, pending, interrupted, missing, malformed, foreign, legacy };
}
