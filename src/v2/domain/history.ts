/**
 * Compare two runs of the same project (protocol §6). A finding is a `confirmed` verdict.
 * It is `absent` (no longer reproduced) only when the same contract was evaluated with at least as many
 * valid, passing treatments as the confirmed run had violating ones. Anything less is `unevaluable`.
 * A changed contract, a missing case or an inconclusive rerun never counts as fixed.
 */
import { contractDigest } from './approval.js';
import type { Case, Disposition, Verdict } from './schemas.js';

export interface RunCase {
  case: Case;
  verdict: Verdict;
}

export type ComparisonStatus = 'new' | 'persistent' | 'absent' | 'unevaluable' | 'none';

export interface CaseComparison {
  caseId: string;
  status: ComparisonStatus;
  before: Disposition | null;
  after: Disposition | null;
  reason: string | null;
}

const treatmentsViolated = (v: Verdict) => v.counts.treatment.violated + v.counts['confirm-treatment'].violated;
const treatmentsValid = (v: Verdict) => v.counts.treatment.valid + v.counts['confirm-treatment'].valid;

export function compareRuns(before: RunCase[], after: RunCase[]): CaseComparison[] {
  const prev = new Map(before.map(r => [r.case.id, r]));
  const next = new Map(after.map(r => [r.case.id, r]));
  const ids = [...new Set([...prev.keys(), ...next.keys()])].sort();
  return ids.map(caseId => {
    const b = prev.get(caseId);
    const a = next.get(caseId);
    const row = (status: ComparisonStatus, reason: string | null = null): CaseComparison =>
      ({ caseId, status, before: b?.verdict.disposition ?? null, after: a?.verdict.disposition ?? null, reason });

    if (b?.verdict.disposition !== 'confirmed') return a?.verdict.disposition === 'confirmed' ? row('new') : row('none');
    if (!a) return row('unevaluable', 'the case was not run again');
    if (contractDigest(a.case) !== contractDigest(b.case)) return row('unevaluable', 'the test, operations or assertions changed');
    switch (a.verdict.disposition) {
      case 'confirmed':
        return row('persistent');
      case 'intermittent':
        return row('persistent', 'reproduced, but not in every valid treatment');
      case 'no-violation-observed': {
        const needed = treatmentsViolated(b.verdict);
        const have = treatmentsValid(a.verdict);
        return have >= needed ? row('absent') : row('unevaluable', `only ${have} valid treatments; ${needed} are needed (run in fix-verification mode)`);
      }
      default:
        return row('unevaluable', a.verdict.code ? `rerun stopped with ${a.verdict.code}` : `rerun was ${a.verdict.disposition}`);
    }
  });
}
