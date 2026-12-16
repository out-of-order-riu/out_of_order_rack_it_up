import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { adjudicateCase } from '../../src/v2/domain/adjudicate.js';
import { openEvidenceStore, type AttemptMeta, type EvidenceStore } from '../../src/v2/evidence/store.js';
import { attempt, DIGEST, fullRun, JOB, kase } from './fixtures.js';

const meta = (sequence: number): AttemptMeta => ({
  sequence,
  source: { revision: 'abc1234', dirtyDigest: null },
  versions: { outoforder: '2.0.0-dev', node: 'v24.15.0', runner: '1.65.2', browser: 'chromium', adapter: '0.0.0' },
  seed: 'seed-1',
});

let root: string;
let store: EvidenceStore;

/** Evidence files are read-only; make them writable again so the temp tree can be removed on Windows too. */
async function unlock(dir: string) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await unlock(full);
    else await chmod(full, 0o644);
  }
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ooo-evidence-'));
  store = openEvidenceStore(root);
});
afterEach(async () => {
  await unlock(root);
  await rm(root, { recursive: true, force: true });
});

describe('evidence store', () => {
  it('round-trips a full job in execution order and the verdict recomputes identically', async () => {
    const run = fullRun();
    // Write in shuffled order: listing must follow the recorded sequence, not write or name order.
    const order = run.map((a, i) => ({ a, i })).reverse();
    for (const { a, i } of order) await store.writeAttempt(a, meta(i));
    const { attempts, incomplete } = await store.listAttempts(JOB);
    expect(incomplete).toEqual([]);
    expect(attempts.map(a => a.attemptId)).toEqual(run.map(a => a.attemptId));
    const verdict = adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: kase, attempts, end: 'completed' });
    expect(verdict.disposition).toBe('confirmed');
    await store.writeVerdict(verdict);
    expect(await store.readVerdict(JOB, kase.id)).toEqual(verdict);
  });

  it('is append-only: an attempt or verdict cannot be written twice', async () => {
    const a = attempt('native');
    await store.writeAttempt(a, meta(0));
    await expect(store.writeAttempt(a, meta(1))).rejects.toThrow();
    const verdict = adjudicateCase({ jobId: JOB, planDigest: DIGEST, case: kase, attempts: [a], end: 'cancelled' });
    await store.writeVerdict(verdict);
    await expect(store.writeVerdict(verdict)).rejects.toThrow();
  });

  it('refuses edited evidence', async () => {
    const a = attempt('control');
    const dir = await store.writeAttempt(a, meta(0));
    const file = path.join(dir, 'attempt.json');
    await chmod(file, 0o644);
    await writeFile(file, (await readFile(file, 'utf8')).replace('"passed"', '"failed"'));
    await expect(store.readAttempt(JOB, a.attemptId)).rejects.toThrow(/manifest hash/);
  });

  it('reports a directory without a manifest as an incomplete write, never as an attempt', async () => {
    await mkdir(path.join(root, 'jobs', JOB, 'attempts', 'attempt-half-written'), { recursive: true });
    const { attempts, incomplete } = await store.listAttempts(JOB);
    expect(attempts).toEqual([]);
    expect(incomplete).toEqual(['attempt-half-written']);
  });

  it('rejects IDs that could escape the store and a relative root', async () => {
    await expect(store.readAttempt('../../etc', 'attempt-0001')).rejects.toThrow();
    await expect(store.readAttempt(JOB, '..\\..\\x')).rejects.toThrow();
    expect(() => openEvidenceStore('relative/dir')).toThrow(/absolute/);
  });

  it('rejects an attempt that fails its schema before touching the disk', async () => {
    const a = attempt('control');
    await expect(store.writeAttempt({ ...a, role: 'treatment' }, meta(0))).rejects.toThrow();
    expect((await store.listAttempts(JOB)).attempts).toEqual([]);
  });
});
