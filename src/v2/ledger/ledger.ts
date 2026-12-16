/**
 * Durable job ledger on SQLite (node:sqlite, built into Node 24): job state, an append-only
 * transition log, an index of stored attempts and verdicts, and fixture leases.
 * The evidence store remains the source of attempt content; the ledger records what exists and in which order.
 *
 * Rules enforced here (protocol §8):
 * - job state only moves along canTransition; every move is logged;
 * - starts are deduplicated by (project, plan digest, client request key);
 * - one lease per fixture; an expired or dirty lease quarantines the fixture instead of being stolen;
 * - on open, unfinished jobs become `interrupted` and their fixtures are quarantined, never resumed.
 */
import { DatabaseSync } from 'node:sqlite';
import { canTransition, OpaqueId, Sha256, Slug, TERMINAL_JOB_STATES, Text, type JobState, type Verdict } from '../domain/schemas.js';
import type { AttemptRole } from '../domain/failureCodes.js';
import type { JobEnd } from '../domain/adjudicate.js';

export interface JobRow {
  id: string;
  project: string;
  projectScope: string | null;
  planDigest: string;
  requestKey: string;
  state: JobState;
  createdAt: number;
  updatedAt: number;
}

export type LeaseResult =
  | { ok: true; expiresAt: number }
  | { ok: false; reason: 'held'; jobId: string }
  | { ok: false; reason: 'quarantined' };

export class LedgerError extends Error {
  override name = 'LedgerError';
}

const jobsTable = (name: 'jobs' | 'jobs_v2') => `CREATE TABLE IF NOT EXISTS ${name} (
  id TEXT PRIMARY KEY, project TEXT NOT NULL, plan_digest TEXT NOT NULL, request_key TEXT NOT NULL,
  state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  project_scope TEXT NOT NULL DEFAULT '',
  UNIQUE (project, project_scope, plan_digest, request_key));`;

const SCHEMA = `
${jobsTable('jobs')}
CREATE INDEX IF NOT EXISTS jobs_project_page ON jobs (project, project_scope, created_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS job_transitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL REFERENCES jobs(id),
  at INTEGER NOT NULL, from_state TEXT NOT NULL, to_state TEXT NOT NULL, note TEXT);
CREATE TABLE IF NOT EXISTS attempts (
  attempt_id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), case_id TEXT NOT NULL,
  role TEXT NOT NULL, sequence INTEGER NOT NULL, UNIQUE (job_id, sequence));
CREATE TABLE IF NOT EXISTS verdicts (
  job_id TEXT NOT NULL REFERENCES jobs(id), case_id TEXT NOT NULL, disposition TEXT NOT NULL,
  code TEXT, stopped_at TEXT, PRIMARY KEY (job_id, case_id));
CREATE TABLE IF NOT EXISTS leases (
  fixture TEXT PRIMARY KEY, job_id TEXT, holder TEXT, expires_at INTEGER, state TEXT NOT NULL);
-- Append-only: history cannot be edited in place.
CREATE TRIGGER IF NOT EXISTS transitions_no_update BEFORE UPDATE ON job_transitions BEGIN SELECT RAISE(ABORT, 'append-only'); END;
CREATE TRIGGER IF NOT EXISTS transitions_no_delete BEFORE DELETE ON job_transitions BEGIN SELECT RAISE(ABORT, 'append-only'); END;
CREATE TRIGGER IF NOT EXISTS attempts_no_update BEFORE UPDATE ON attempts BEGIN SELECT RAISE(ABORT, 'append-only'); END;
CREATE TRIGGER IF NOT EXISTS verdicts_no_update BEFORE UPDATE ON verdicts BEGIN SELECT RAISE(ABORT, 'append-only'); END;
`;

const toJob = (r: Record<string, unknown>): JobRow => ({
  id: String(r.id), project: String(r.project), planDigest: String(r.plan_digest), requestKey: String(r.request_key),
  projectScope: typeof r.project_scope === 'string' && r.project_scope !== '' ? r.project_scope : null,
  state: String(r.state) as JobState, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
});

export function openLedger(file: string, options: { now?: () => number; newId?: () => string } = {}) {
  const now = options.now ?? Date.now;
  const newId = options.newId ?? (() => 'job-' + crypto.randomUUID());
  // The v1 migration rebuilds the parent table while retaining its child rows.
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false });
  function tx<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    tx(() => {
      const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
      if (version > 2) throw new LedgerError(`ledger schema version ${version} is newer than this build supports`);
      if (version === 2) return;
      if (version === 1) {
        db.exec(`${jobsTable('jobs_v2')}
          INSERT INTO jobs_v2 (id, project, plan_digest, request_key, state, created_at, updated_at)
            SELECT id, project, plan_digest, request_key, state, created_at, updated_at FROM jobs;
          DROP TABLE jobs;
          ALTER TABLE jobs_v2 RENAME TO jobs;`);
      }
      db.exec(SCHEMA);
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new LedgerError('ledger has inconsistent references');
      db.exec('PRAGMA user_version = 2');
    });
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  } catch (error) {
    db.close();
    throw error;
  }

  function getJob(id: string): JobRow | undefined {
    const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(OpaqueId.parse(id));
    return row ? toJob(row) : undefined;
  }

  function move(id: string, to: JobState, note: string | null) {
    const job = getJob(id);
    if (!job) throw new LedgerError(`unknown job ${id}`);
    if (!canTransition(job.state, to)) throw new LedgerError(`job ${id}: ${job.state} → ${to} is not allowed`);
    const at = now();
    db.prepare('UPDATE jobs SET state = ?, updated_at = ? WHERE id = ?').run(to, at, id);
    db.prepare('INSERT INTO job_transitions (job_id, at, from_state, to_state, note) VALUES (?, ?, ?, ?, ?)').run(id, at, job.state, to, note);
  }

  function quarantine(fixture: string) {
    db.prepare(`INSERT INTO leases (fixture, job_id, holder, expires_at, state) VALUES (?, NULL, NULL, NULL, 'quarantined')
      ON CONFLICT(fixture) DO UPDATE SET job_id = NULL, holder = NULL, expires_at = NULL, state = 'quarantined'`).run(fixture);
  }

  const ledger = {
    /** Accept a job. The same (project, plan, request key) returns the existing job instead of a second one. */
    createJob(input: { project: string; projectScope?: string; planDigest: string; requestKey: string }): { job: JobRow; created: boolean } {
      const project = Slug.parse(input.project);
      const scope = input.projectScope === undefined ? '' : Sha256.parse(input.projectScope);
      const planDigest = Sha256.parse(input.planDigest);
      const requestKey = Text(128).parse(input.requestKey);
      return tx(() => {
        const existing = db.prepare('SELECT * FROM jobs WHERE project = ? AND project_scope = ? AND plan_digest = ? AND request_key = ?').get(project, scope, planDigest, requestKey);
        if (existing) return { job: toJob(existing), created: false };
        const id = OpaqueId.parse(newId());
        const at = now();
        db.prepare('INSERT INTO jobs (id, project, project_scope, plan_digest, request_key, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, project, scope, planDigest, requestKey, 'queued', at, at);
        return { job: getJob(id) as JobRow, created: true };
      });
    },

    getJob,

    transition(id: string, to: JobState, note?: string) {
      tx(() => { move(id, to, note ?? null); });
    },

    transitions(id: string): { from: JobState; to: JobState; at: number; note: string | null }[] {
      return db.prepare('SELECT from_state, to_state, at, note FROM job_transitions WHERE job_id = ? ORDER BY id').all(OpaqueId.parse(id))
        .map(r => ({ from: r.from_state as JobState, to: r.to_state as JobState, at: Number(r.at), note: r.note === null ? null : String(r.note) }));
    },

    /** Newest first; `before` is the createdAt/id cursor of the last row of the previous page. */
    listJobs(project: string, page: { projectScope?: string; limit?: number; before?: { createdAt: number; id: string } } = {}): JobRow[] {
      const limit = Math.min(Math.max(page.limit ?? 20, 1), 100);
      const scopeFilter = page.projectScope === undefined ? '' : ' AND project_scope = ?';
      const cursorFilter = page.before ? ' AND (created_at < ? OR (created_at = ? AND id < ?))' : '';
      const params = [Slug.parse(project)];
      if (page.projectScope !== undefined) params.push(Sha256.parse(page.projectScope));
      const cursor = page.before ? [page.before.createdAt, page.before.createdAt, OpaqueId.parse(page.before.id)] : [];
      const rows = db.prepare(`SELECT * FROM jobs WHERE project = ?${scopeFilter}${cursorFilter} ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(...params, ...cursor, limit);
      return rows.map(toJob);
    },

    recordAttempt(a: { jobId: string; attemptId: string; caseId: string; role: AttemptRole; sequence: number }) {
      const job = getJob(a.jobId);
      if (!job || TERMINAL_JOB_STATES.includes(job.state)) throw new LedgerError(`job ${a.jobId} is not accepting attempts`);
      db.prepare('INSERT INTO attempts (attempt_id, job_id, case_id, role, sequence) VALUES (?, ?, ?, ?, ?)')
        .run(OpaqueId.parse(a.attemptId), a.jobId, Slug.parse(a.caseId), a.role, a.sequence);
    },

    attempts(jobId: string) {
      return db.prepare('SELECT attempt_id, case_id, role, sequence FROM attempts WHERE job_id = ? ORDER BY sequence').all(OpaqueId.parse(jobId))
        .map(r => ({ attemptId: String(r.attempt_id), caseId: String(r.case_id), role: String(r.role) as AttemptRole, sequence: Number(r.sequence) }));
    },

    recordVerdict(v: Verdict) {
      db.prepare('INSERT INTO verdicts (job_id, case_id, disposition, code, stopped_at) VALUES (?, ?, ?, ?, ?)')
        .run(v.jobId, v.caseId, v.disposition, v.code ?? null, v.stoppedAt ?? null);
    },

    verdicts(jobId: string) {
      return db.prepare('SELECT case_id, disposition, code, stopped_at FROM verdicts WHERE job_id = ? ORDER BY case_id').all(OpaqueId.parse(jobId))
        .map(r => ({ caseId: String(r.case_id), disposition: String(r.disposition), code: r.code === null ? null : String(r.code), stoppedAt: r.stopped_at === null ? null : String(r.stopped_at) }));
    },

    /** One holder per fixture. An expired lease means its holder vanished mid-attempt: quarantine, do not steal. */
    acquireLease(fixture: string, jobId: string, holder: string, ttlMs: number): LeaseResult {
      const name = Slug.parse(fixture);
      return tx(() => {
        const row = db.prepare('SELECT * FROM leases WHERE fixture = ?').get(name);
        const t = now();
        if (row?.state === 'quarantined') return { ok: false, reason: 'quarantined' } as const;
        if (row?.state === 'held') {
          if (Number(row.expires_at) > t) return { ok: false, reason: 'held', jobId: String(row.job_id) } as const;
          quarantine(name);
          return { ok: false, reason: 'quarantined' } as const;
        }
        const expiresAt = t + ttlMs;
        db.prepare(`INSERT INTO leases (fixture, job_id, holder, expires_at, state) VALUES (?, ?, ?, ?, 'held')
          ON CONFLICT(fixture) DO UPDATE SET job_id = excluded.job_id, holder = excluded.holder, expires_at = excluded.expires_at, state = 'held'`)
          .run(name, OpaqueId.parse(jobId), Text(128).parse(holder), expiresAt);
        return { ok: true, expiresAt } as const;
      });
    },

    /** Extend a live lease. False when the holder lost it (expired, quarantined or taken). */
    heartbeat(fixture: string, holder: string, ttlMs: number): boolean {
      const t = now();
      const r = db.prepare(`UPDATE leases SET expires_at = ? WHERE fixture = ? AND holder = ? AND state = 'held' AND expires_at > ?`)
        .run(t + ttlMs, Slug.parse(fixture), holder, t);
      return Number(r.changes) === 1;
    },

    /** Release after cleanup. A fixture whose cleanup was not verified is quarantined. */
    releaseLease(fixture: string, holder: string, cleanup: 'verified' | 'failed') {
      tx(() => {
        const row = db.prepare('SELECT holder, state FROM leases WHERE fixture = ?').get(Slug.parse(fixture));
        if (!row || row.state !== 'held' || row.holder !== holder) throw new LedgerError(`${fixture} is not held by ${holder}`);
        if (cleanup === 'verified') db.prepare('DELETE FROM leases WHERE fixture = ?').run(fixture);
        else quarantine(fixture);
      });
    },

    /** Only after a developer-run reset has been verified outside the agent channel. */
    clearQuarantine(fixture: string, proof: { resetVerified: true }) {
      // Callers may be untyped (JSON from a CLI); check the value, not just the type.
      if ((proof as { resetVerified?: unknown }).resetVerified !== true) throw new LedgerError('clearing a quarantine needs a verified reset');
      db.prepare(`DELETE FROM leases WHERE fixture = ? AND state = 'quarantined'`).run(Slug.parse(fixture));
    },

    leaseState(fixture: string): 'free' | 'held' | 'quarantined' {
      const row = db.prepare('SELECT state FROM leases WHERE fixture = ?').get(Slug.parse(fixture));
      return row ? (String(row.state) as 'held' | 'quarantined') : 'free';
    },

    liveLease(fixture: string, jobId: string): string | undefined {
      const row = db.prepare("SELECT holder FROM leases WHERE fixture = ? AND job_id = ? AND state = 'held' AND expires_at > ?")
        .get(Slug.parse(fixture), OpaqueId.parse(jobId), now());
      return typeof row?.holder === 'string' ? row.holder : undefined;
    },

    /** Publish the ready read endpoint only while this coordinator still owns the lease. */
    renameLiveLease(fixture: string, holder: string, nextHolder: string): boolean {
      const r = db.prepare("UPDATE leases SET holder = ? WHERE fixture = ? AND holder = ? AND state = 'held' AND expires_at > ?")
        .run(Text(128).parse(nextHolder), Slug.parse(fixture), holder, now());
      return Number(r.changes) === 1;
    },

    /**
     * Run on coordinator start. Several coordinators may share one ledger, so only abandoned jobs are
     * recovered: no unexpired fixture lease (its holder stopped heartbeating), and no change for
     * `staleAfterMs`. Those become `interrupted` and their expired leases are quarantined. Returns the
     * interrupted jobs; their cases are adjudicated with end = 'interrupted'.
     */
    recoverInterrupted(staleAfterMs = 0): JobRow[] {
      return tx(() => {
        const t = now();
        const live = new Set(db.prepare(`SELECT job_id FROM leases WHERE state = 'held' AND expires_at > ?`).all(t).map(r => String(r.job_id)));
        const open = db.prepare(`SELECT * FROM jobs WHERE state NOT IN ('completed', 'failed', 'cancelled', 'interrupted')`).all().map(toJob)
          .filter(j => !live.has(j.id) && t - j.updatedAt >= staleAfterMs);
        for (const job of open) move(job.id, 'interrupted', 'coordinator stopped');
        for (const r of db.prepare(`SELECT fixture FROM leases WHERE state = 'held' AND expires_at <= ?`).all(t)) quarantine(String(r.fixture));
        return open.map(j => getJob(j.id) as JobRow);
      });
    },

    /** The adjudicator's view of how a job ended. */
    jobEnd(id: string): JobEnd {
      const state = getJob(id)?.state;
      if (state === 'completed' || state === 'cancelled' || state === 'interrupted' || state === 'failed') return state;
      throw new LedgerError(`job ${id} has not ended (${state ?? 'unknown'})`);
    },

    close() {
      db.close();
    },
  };
  return ledger;
}
export type Ledger = ReturnType<typeof openLedger>;
