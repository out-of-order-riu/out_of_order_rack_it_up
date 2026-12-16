import { adjudicateCase } from '../domain/adjudicate.js';
import { ATTEMPT_ROLES } from '../domain/failureCodes.js';
import { Slug, TERMINAL_JOB_STATES, type Attempt, type Verdict } from '../domain/schemas.js';
import { EvidenceError, type EvidenceStore } from '../evidence/store.js';
import type { JobRow, Ledger } from '../ledger/ledger.js';

type ReadContext = { store: EvidenceStore; ledger: Ledger };

export async function readRunEvidence({ store, ledger }: ReadContext, job: JobRow) {
  // Only published records can support a verdict. A coordinator can still be writing
  // evidence after we capture the job state, so use the ledger indices from this read.
  const indexed = ledger.verdicts(job.id);
  const attempts = ledger.attempts(job.id);
  const snapshots = new Map((await store.listCases(job.id)).map(c => [c.id, c]));
  const ids = new Set([...snapshots.keys(), ...indexed.map(v => Slug.parse(v.caseId)), ...attempts.map(a => Slug.parse(a.caseId))]);
  if (ids.size > 100) throw new EvidenceError('too many case records');
  const cases = [];
  for (const caseId of [...ids].sort()) {
    const snapshot = snapshots.get(caseId);
    const entry = indexed.find(v => v.caseId === caseId);
    let verdict: Verdict | undefined;
    if (snapshot && entry) {
      try {
        const stored = await store.readVerdict(job.id, caseId);
        if (stored.planDigest === job.planDigest && stored.disposition === entry.disposition &&
            (stored.code ?? null) === entry.code && (stored.stoppedAt ?? null) === entry.stoppedAt &&
            (!stored.violatedAssertion || snapshot.assertions.includes(stored.violatedAssertion)) &&
            (job.state === 'completed' || (TERMINAL_JOB_STATES.includes(job.state) && stored.code))) {
          verdict = stored;
        }
      } catch {
        // A missing or unreadable verdict leaves the case unavailable.
      }
    }
    const pending = snapshot && !entry && !TERMINAL_JOB_STATES.includes(job.state);
    cases.push({ caseId, snapshot, verdict, pending, attempts: attempts.filter(a => a.caseId === caseId) });
  }
  return cases;
}

type RunCaseRead = Awaited<ReturnType<typeof readRunEvidence>>[number];
type IndexedAttempt = RunCaseRead['attempts'][number];

async function readOwnedAttempt(store: EvidenceStore, job: JobRow, caseId: string, id: string, entry?: IndexedAttempt) {
  try {
    const record = await store.readAttempt(job.id, id);
    if (record.attempt.caseId === caseId && record.attempt.planDigest === job.planDigest &&
        (!entry || (record.attempt.role === entry.role && record.manifest.sequence === entry.sequence))) return record;
  } catch {
    // Evidence unavailable, including a partially written or corrupted record.
  }
  return undefined;
}

export async function readIndexedAttempt(store: EvidenceStore, job: JobRow, entry: IndexedAttempt) {
  return (await readOwnedAttempt(store, job, entry.caseId, entry.attemptId, entry))?.attempt;
}

export async function readVerdictAttempts(store: EvidenceStore, job: JobRow, run: RunCaseRead): Promise<Attempt[] | undefined> {
  const { verdict, snapshot } = run;
  if (!verdict || !snapshot) return undefined;
  const byId = new Map(run.attempts.map(a => [a.attemptId, a]));
  const listed = new Set(verdict.attemptIds);
  if (listed.size !== verdict.attemptIds.length || run.attempts.some(a => !listed.has(a.attemptId)) ||
      (job.state === 'completed' && byId.size !== listed.size)) return undefined;
  const attempts: Attempt[] = [];
  let sequence = -1;
  for (const id of verdict.attemptIds) {
    // An interrupted coordinator can finish writing an attempt after the
    // ledger stops accepting attempt rows. Its verdict references that evidence.
    const record = await readOwnedAttempt(store, job, run.caseId, id, byId.get(id));
    if (!record || record.manifest.sequence <= sequence) return undefined;
    sequence = record.manifest.sequence;
    attempts.push(record.attempt);
  }
  // Check saved verdicts against the same adjudicator that wrote them. A
  // passing treatment followed by confirmation attempts is fix verification.
  const verified = adjudicateCase({
    jobId: job.id, planDigest: job.planDigest, case: snapshot, attempts, end: 'completed',
    verifyFix: verdict.counts['confirm-treatment'].run > 0,
  });
  if (!verdict.code && (verified.disposition !== verdict.disposition || verified.violatedAssertion !== verdict.violatedAssertion)) {
    return undefined;
  }
  const countsMatch = ATTEMPT_ROLES.every(role => {
    const counts = verdict.counts[role];
    const actual = verified.counts[role];
    return actual.run === counts.run && actual.valid === counts.valid && actual.violated === counts.violated;
  });
  return countsMatch && verified.unmatchedRequests === verdict.unmatchedRequests ? attempts : undefined;
}
