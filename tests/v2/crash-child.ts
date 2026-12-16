// Child process for ledger-crash.test.ts: write to the ledger, then hang mid-transaction until killed.
import { DatabaseSync } from 'node:sqlite';
import { openLedger } from '../../src/v2/ledger/ledger.js';

const [file, digest] = process.argv.slice(2) as [string, string];
const ledger = openLedger(file, { newId: () => 'job-committed' });
const { job } = ledger.createJob({ project: 'mealie', planDigest: digest, requestKey: 'crash' });
ledger.transition(job.id, 'preparing');
ledger.transition(job.id, 'control');
ledger.acquireLease('mealie-db', job.id, 'worker-1', 60_000);
ledger.recordAttempt({ jobId: job.id, attemptId: 'att-native-1', caseId: 'search-latest', role: 'native', sequence: 0 });

// A second connection opens a write that never commits: the parent kills us while it is open.
const raw = new DatabaseSync(file);
raw.exec('BEGIN IMMEDIATE');
raw.prepare(`INSERT INTO jobs (id, project, plan_digest, request_key, state, created_at, updated_at)
  VALUES ('job-uncommitted', 'mealie', ?, 'torn', 'queued', 0, 0)`).run(digest);
process.stdout.write('in-transaction\n');
setInterval(() => undefined, 1_000);
