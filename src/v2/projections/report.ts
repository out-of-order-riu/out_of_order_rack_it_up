/**
 * Sanitized case report: the only view of evidence that leaves the private store (CLI, dashboard, MCP).
 * Built by allowlist and validated against a strict schema. Display labels use
 * registered IDs, and stop conditions and remedies come from the failure-code table.
 */
import { z } from 'zod';
import { assessAttempt } from '../domain/adjudicate.js';
import { ATTEMPT_ROLES, FAILURE_CODES, FAILURE_CODE_IDS, FUNNEL_STAGES } from '../domain/failureCodes.js';
import { DISPOSITIONS, HTTP_METHODS, OpaqueId, Slug, VerdictSchema, type Attempt, type Case, type Verdict } from '../domain/schemas.js';

const Shown = z.string().max(600);
const RoleCount = z.strictObject({ run: z.number().int(), valid: z.number().int(), violated: z.number().int() });

export const CaseReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  protocolVersion: z.literal(1),
  jobId: OpaqueId,
  caseId: Slug,
  testTitle: Shown,
  disposition: z.enum(DISPOSITIONS),
  /** Only confirmed findings are scored; everything else is shown separately. */
  scored: z.boolean(),
  stoppedAt: z.enum(FUNNEL_STAGES).nullable(),
  violatedAssertion: Slug.nullable(),
  stop: z.strictObject({
    code: z.enum(FAILURE_CODE_IDS),
    condition: Shown,
    remedy: Shown,
    observation: Shown.nullable(),
    attemptId: OpaqueId.nullable(),
  }).nullable(),
  operations: z.array(z.strictObject({ id: Slug, method: z.enum(HTTP_METHODS), path: Shown, role: z.enum(['earlier', 'later', 'other']) })),
  counts: z.strictObject(Object.fromEntries(ATTEMPT_ROLES.map(r => [r, RoleCount])) as Record<(typeof ATTEMPT_ROLES)[number], typeof RoleCount>),
  unmatchedRequests: z.number().int(),
  attempts: z.array(z.strictObject({
    attemptId: OpaqueId,
    role: z.enum(ATTEMPT_ROLES),
    pairIndex: z.number().int().nullable(),
    valid: z.boolean(),
    outcome: z.enum(['passed', 'violated', 'unnamed-failure']).nullable(),
    code: z.enum(FAILURE_CODE_IDS).nullable(),
    durationMs: z.number(),
  })),
});
export type CaseReport = z.infer<typeof CaseReportSchema>;

export function projectCaseReport(c: Case, verdictInput: Verdict, attempts: Attempt[]): CaseReport {
  const verdict = VerdictSchema.parse(verdictInput);
  if (verdict.caseId !== c.id) throw new Error('verdict and case differ');
  const caseAttempts = attempts.filter(a => a.jobId === verdict.jobId && a.caseId === c.id);
  // Must match the adjudicator's own reference revision, so the per-attempt view agrees with the verdict.
  const firstRevision = caseAttempts[0]?.fixture.revision ?? null;
  const report: CaseReport = {
    schemaVersion: 1,
    protocolVersion: verdict.protocolVersion,
    jobId: verdict.jobId,
    caseId: verdict.caseId,
    testTitle: c.id,
    disposition: verdict.disposition,
    scored: verdict.disposition === 'confirmed',
    stoppedAt: verdict.stoppedAt ?? null,
    violatedAssertion: verdict.violatedAssertion ?? null,
    stop: verdict.code ? {
      code: verdict.code,
      condition: FAILURE_CODES[verdict.code].condition,
      remedy: FAILURE_CODES[verdict.code].remedy,
      observation: null,
      attemptId: caseAttempts.some(a => a.attemptId === verdict.evidence?.attemptId)
        ? verdict.evidence?.attemptId ?? null : null,
    } : null,
    operations: c.operations.map(o => ({ id: o.id, method: o.method, path: '',
      role: o.id === c.pair.earlier ? 'earlier' as const : o.id === c.pair.later ? 'later' as const : 'other' as const })),
    counts: Object.fromEntries(ATTEMPT_ROLES.map(r => [r, { run: verdict.counts[r].run, valid: verdict.counts[r].valid, violated: verdict.counts[r].violated }])) as CaseReport['counts'],
    unmatchedRequests: verdict.unmatchedRequests,
    attempts: caseAttempts.map(a => {
      const r = assessAttempt(c, a, firstRevision);
      return {
        attemptId: a.attemptId,
        role: a.role,
        pairIndex: a.pairIndex ?? null,
        valid: r.valid,
        outcome: r.valid ? r.outcome : null,
        code: r.valid ? null : r.code,
        durationMs: a.durationMs,
      };
    }),
  };
  return CaseReportSchema.parse(report);
}
