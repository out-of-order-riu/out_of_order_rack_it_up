import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openLedger, type Ledger } from '../../src/v2/ledger/ledger.js';
import { adjudicateCase } from '../../src/v2/domain/adjudicate.js';
import { attempt, DIGEST, kase } from './fixtures.js';

let dir: string;
let file: string;
let clock = 1_000;
let ids = 0;
let ledger: Ledger;
const open = () => openLedger(file, { now: () => clock, newId: () => `job-${String(++ids).padStart(8, '0')}` });

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ooo-ledger-'));
  file = path.join(dir, 'ledger.sqlite');
  clock = 1_000;
  ids = 0;
  ledger = open();
});
afterEach(async () => {
  ledger.close();
  await rm(dir, { recursive: true, force: true });
});

const start = (requestKey = 'client-1') => ledger.createJob({ project: 'mealie', planDigest: DIGEST, requestKey });

describe('jobs', () => {
  it('migrates v1 history without assigning root ownership or losing dependent rows', () => {
    const legacyFile = path.join(dir, 'legacy.sqlite');
    const v1 = new DatabaseSync(legacyFile);
    v1.exec(`PRAGMA user_version = 1;
      CREATE TABLE jobs (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, plan_digest TEXT NOT NULL, request_key TEXT NOT NULL,
        state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE (project, plan_digest, request_key));
      CREATE TABLE job_transitions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL REFERENCES jobs(id),
        at INTEGER NOT NULL, from_state TEXT NOT NULL, to_state TEXT NOT NULL, note TEXT);
      INSERT INTO jobs VALUES ('job-legacy', 'mealie', '${DIGEST}', 'key', 'preparing', 1, 1);
      INSERT INTO job_transitions (job_id, at, from_state, to_state) VALUES ('job-legacy', 1, 'queued', 'preparing');`);
    v1.close();
    const migrated = openLedger(legacyFile);
    try {
      expect(migrated.getJob('job-legacy')).toMatchObject({ project: 'mealie', projectScope: null, state: 'preparing' });
      expect(migrated.transitions('job-legacy')).toMatchObject([{ to: 'preparing' }]);
      expect(migrated.listJobs('mealie', { projectScope: DIGEST })).toEqual([]);
      const input = { project: 'mealie', projectScope: DIGEST, planDigest: DIGEST, requestKey: 'key' };
      const scoped = migrated.createJob(input);
      expect(scoped.created).toBe(true);
      expect(migrated.createJob(input)).toEqual({ ...scoped, created: false });
      expect(migrated.listJobs('mealie', { projectScope: DIGEST })).toEqual([scoped.job]);
    } finally { migrated.close(); }
  });

  it('deduplicates a repeated start by project, plan and request key', () => {
    const a = start();
    const b = start();
    expect(a.created).toBe(true);
    expect(b).toEqual({ job: a.job, created: false });
    expect(start('client-2').created).toBe(true);
  });

  it('enforces the state machine and logs every move', () => {
    const { job } = start();
    ledger.transition(job.id, 'preparing');
    ledger.transition(job.id, 'control');
    expect(() => { ledger.transition(job.id, 'preparing'); }).toThrow(/not allowed/);
    expect(() => { ledger.transition(job.id, 'completed'); }).toThrow(/not allowed/);
    ledger.transition(job.id, 'finalizing', 'control failed');
    ledger.transition(job.id, 'completed');
    expect(ledger.transitions(job.id).map(t => t.to)).toEqual(['preparing', 'control', 'finalizing', 'completed']);
    expect(ledger.jobEnd(job.id)).toBe('completed');
  });

  it('keeps the transition log append-only even against direct SQL', () => {
    const { job } = start();
    ledger.transition(job.id, 'preparing');
    const raw = new DatabaseSync(file);
    expect(() => { raw.exec('UPDATE job_transitions SET to_state = \'completed\''); }).toThrow(/append-only/);
    expect(() => { raw.exec('DELETE FROM job_transitions'); }).toThrow(/append-only/);
    raw.close();
  });

  it('refuses attempts for a finished job and duplicate sequence numbers', () => {
    const { job } = start();
    ledger.recordAttempt({ jobId: job.id, attemptId: 'attempt-0001', caseId: 'search-latest', role: 'native', sequence: 0 });
    expect(() => { ledger.recordAttempt({ jobId: job.id, attemptId: 'attempt-0002', caseId: 'search-latest', role: 'control', sequence: 0 }); }).toThrow();
    ledger.transition(job.id, 'cancelled');
    expect(() => { ledger.recordAttempt({ jobId: job.id, attemptId: 'attempt-0003', caseId: 'search-latest', role: 'control', sequence: 1 }); }).toThrow(/not accepting/);
    expect(ledger.attempts(job.id).map(a => a.attemptId)).toEqual(['attempt-0001']);
  });

  it('pages job history newest first', () => {
    for (let i = 0; i < 5; i++) { clock += 10; start(`k${i}`); }
    const first = ledger.listJobs('mealie', { limit: 2 });
    const last = first.at(-1);
    if (!last) throw new Error('no page');
    const second = ledger.listJobs('mealie', { limit: 2, before: last });
    expect([...first, ...second].map(j => j.requestKey)).toEqual(['k4', 'k3', 'k2', 'k1']);
  });
});

describe('fixture leases', () => {
  it('gives a fixture to one holder at a time', () => {
    const { job } = start();
    expect(ledger.acquireLease('mealie-331', job.id, 'worker-1', 1_000).ok).toBe(true);
    expect(ledger.acquireLease('mealie-331', job.id, 'worker-2', 1_000)).toEqual({ ok: false, reason: 'held', jobId: job.id });
    expect(ledger.heartbeat('mealie-331', 'worker-2', 1_000)).toBe(false);
    expect(ledger.heartbeat('mealie-331', 'worker-1', 1_000)).toBe(true);
    ledger.releaseLease('mealie-331', 'worker-1', 'verified');
    expect(ledger.leaseState('mealie-331')).toBe('free');
  });

  it('quarantines an abandoned (expired) lease instead of handing it over', () => {
    const { job } = start();
    ledger.acquireLease('mealie-331', job.id, 'worker-1', 1_000);
    clock += 5_000;
    expect(ledger.heartbeat('mealie-331', 'worker-1', 1_000)).toBe(false);
    expect(ledger.acquireLease('mealie-331', job.id, 'worker-2', 1_000)).toEqual({ ok: false, reason: 'quarantined' });
    expect(() => { ledger.clearQuarantine('mealie-331', { resetVerified: false as unknown as true }); }).toThrow(/verified reset/);
    ledger.clearQuarantine('mealie-331', { resetVerified: true });
    expect(ledger.acquireLease('mealie-331', job.id, 'worker-2', 1_000).ok).toBe(true);
  });

  it('quarantines a fixture whose cleanup failed', () => {
    const { job } = start();
    ledger.acquireLease('mealie-331', job.id, 'worker-1', 1_000);
    ledger.releaseLease('mealie-331', 'worker-1', 'failed');
    expect(ledger.leaseState('mealie-331')).toBe('quarantined');
  });
});

describe('restart recovery', () => {
  it('leaves jobs of other live coordinators alone', () => {
    const live = start().job;
    ledger.transition(live.id, 'preparing');
    ledger.acquireLease('mealie-331', live.id, 'worker-1', 30_000);
    const young = start('client-2').job;
    ledger.transition(young.id, 'preparing');
    clock += 10_000;
    expect(ledger.recoverInterrupted(30_000)).toEqual([]);
    expect(ledger.leaseState('mealie-331')).toBe('held');
    clock += 30_000; // the holder stopped heartbeating and the lease expired; the young job went stale
    expect(ledger.recoverInterrupted(30_000).map(j => j.id).sort()).toEqual([live.id, young.id].sort());
    expect(ledger.leaseState('mealie-331')).toBe('quarantined');
  });

  it('marks unfinished jobs interrupted, quarantines their fixtures, and the verdict blames the job', () => {
    const { job } = start();
    ledger.transition(job.id, 'preparing');
    ledger.transition(job.id, 'control');
    ledger.acquireLease('mealie-331', job.id, 'worker-1', 60_000);
    const done = start('client-2').job;
    ledger.transition(done.id, 'cancelled');
    ledger.close();

    ledger = open(); // the coordinator restarts after the dead holder's lease expired
    clock += 60_001;
    const recovered = ledger.recoverInterrupted();
    expect(recovered.map(j => [j.id, j.state])).toEqual([[job.id, 'interrupted']]);
    expect(ledger.getJob(done.id)?.state).toBe('cancelled');
    expect(ledger.leaseState('mealie-331')).toBe('quarantined');

    const verdict = adjudicateCase({ jobId: job.id, planDigest: DIGEST, case: { ...kase }, attempts: [{ ...attempt('native'), jobId: job.id }], end: ledger.jobEnd(job.id) });
    expect([verdict.disposition, verdict.code]).toEqual(['inconclusive', 'JOB_INTERRUPTED']);
    ledger.recordVerdict(verdict);
    expect(ledger.verdicts(job.id)).toEqual([{ caseId: kase.id, disposition: 'inconclusive', code: 'JOB_INTERRUPTED', stoppedAt: 'control-valid' }]);
  });
});
