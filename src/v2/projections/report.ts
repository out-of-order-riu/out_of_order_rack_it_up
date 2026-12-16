/**
 * Sanitized case report: the only view of evidence that leaves the private store (CLI, dashboard, MCP).
 * Built by allowlist: each field is copied on purpose, never spread from the source. Raw event paths,
 * query values, fixture commands, revisions and runner details are never included. Free text that
 * must be shown is passed through `sanitizeText`. The result is validated against a strict schema,
 * so a field added by mistake fails instead of leaking.
 */
import { z } from 'zod';
import { assessAttempt } from '../domain/adjudicate.js';
import { ATTEMPT_ROLES, FAILURE_CODES, FAILURE_CODE_IDS, FUNNEL_STAGES } from '../domain/failureCodes.js';
import { DISPOSITIONS, HTTP_METHODS, OpaqueId, Slug, VerdictSchema, type Attempt, type Case, type Verdict } from '../domain/schemas.js';

// Ported from src/detect/sanitize.ts (V1 BUILTIN_SECRET_PATTERNS), plus personal data and local paths.
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /\bBasic\s+[A-Za-z0-9+/]+=*/gi,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/g,
  /\bsk_(live|test)_[A-Za-z0-9]{8,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /((?:authorization|cookie|set-cookie|x-api-key)\s*[:=]\s*)[^\s;,"'}\]]+/gi,
  /((?:password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?id)\s*[:=]\s*["']?)[^\s&;,"'}\]]+/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /(?<![\w/])[A-Za-z]:[\\/][^\s"']*/g,
  /\/(?:Users|home)\/[^\s"']+/g,
  /\b\d{1,3}(?:\.\d{1,3}){3}\b(?<!\b127\.0\.0\.1\b)/g,
];

export function sanitizeText(input: string, maxLength = 500): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (...args: unknown[]) => {
      const prefix = args[1];
      return typeof prefix === 'string' && prefix.length > 0 && args.length > 3 ? `${prefix}<REDACTED>` : '<REDACTED>';
    });
  }
  return out.length > maxLength ? `${out.slice(0, maxLength)}…[truncated]` : out;
}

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
  // Must match the adjudicator's own reference revision, so the per-attempt view agrees with the verdict.
  const firstRevision = attempts[0]?.fixture.revision ?? null;
  const report: CaseReport = {
    schemaVersion: 1,
    protocolVersion: verdict.protocolVersion,
    jobId: verdict.jobId,
    caseId: verdict.caseId,
    testTitle: sanitizeText(c.test.title),
    disposition: verdict.disposition,
    scored: verdict.disposition === 'confirmed',
    stoppedAt: verdict.stoppedAt ?? null,
    violatedAssertion: verdict.violatedAssertion ?? null,
    stop: verdict.code ? {
      code: verdict.code,
      condition: FAILURE_CODES[verdict.code].condition,
      remedy: FAILURE_CODES[verdict.code].remedy,
      observation: verdict.evidence ? sanitizeText(verdict.evidence.observation) : null,
      attemptId: verdict.evidence?.attemptId ?? null,
    } : null,
    // Query discriminators are business values and stay private.
    operations: c.operations.map(o => ({ id: o.id, method: o.method, path: sanitizeText(o.path),
      role: o.id === c.pair.earlier ? 'earlier' as const : o.id === c.pair.later ? 'later' as const : 'other' as const })),
    counts: Object.fromEntries(ATTEMPT_ROLES.map(r => [r, { run: verdict.counts[r].run, valid: verdict.counts[r].valid, violated: verdict.counts[r].violated }])) as CaseReport['counts'],
    unmatchedRequests: verdict.unmatchedRequests,
    attempts: attempts.filter(a => a.jobId === verdict.jobId && a.caseId === c.id).map(a => {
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
