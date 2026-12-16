/**
 * Read-only MCP tool handlers (plan §5). Transport-free: Person A's stdio server registers TOOLS.
 *
 * Boundaries:
 * - inputs are opaque IDs and small integers only: no URLs, paths, commands or free text;
 * - every handler sees only the project bound at startup; other projects' jobs are "not-found";
 * - outputs are built from allowlisted fields and the result size is capped;
 * - nothing here starts, cancels or changes a job, a grant or a fixture.
 */
import { z } from 'zod';
import { assessAttempt, funnel, supportCode } from '../domain/adjudicate.js';
import { compareRuns, type RunCase } from '../domain/history.js';
import { JOB_STATES, ManifestSchema, OpaqueId, Slug, TERMINAL_JOB_STATES, type Attempt, type Manifest } from '../domain/schemas.js';
import { EvidenceError, type EvidenceStore } from '../evidence/store.js';
import type { Ledger } from '../ledger/ledger.js';
import { projectCaseReport } from '../projections/report.js';
import { readIndexedAttempt, readRunEvidence, readVerdictAttempts } from '../projections/runEvidence.js';
import { projectDoctor, type InspectProject } from './project.js';

export interface RunReadContext {
  project: string;
  projectScope: string;
  ledger: Ledger;
  store: EvidenceStore;
}

export interface ToolContext extends RunReadContext {
  /** The project's manifest as read from disk; validated here, never trusted. */
  manifest: unknown;
  inspectProject: InspectProject;
}

export const MAX_RESPONSE_BYTES = 64 * 1024;
export type Result = { ok: true; data: Record<string, unknown> } | { ok: false; error: { code: 'invalid-input' | 'not-found' | 'manifest-invalid' | 'response-too-large' | 'unavailable'; message: string } };

const fail = (code: Extract<Result, { ok: false }>['error']['code'], message: string): Result => ({ ok: false, error: { code, message } });

function bounded(data: Record<string, unknown>): Result {
  const size = Buffer.byteLength(JSON.stringify(data));
  return size > MAX_RESPONSE_BYTES ? fail('response-too-large', `response would be ${size} bytes; narrow the request`) : { ok: true, data };
}

function manifestOf(ctx: ToolContext): Manifest | null {
  const parsed = ManifestSchema.safeParse(ctx.manifest);
  return parsed.success && parsed.data.project === ctx.project ? parsed.data : null;
}

function ownJob(ctx: RunReadContext, jobId: string) {
  const job = ctx.ledger.getJob(jobId);
  return job && job.project === ctx.project && job.projectScope === ctx.projectScope ? checkedJob(job) : undefined;
}

function checkedJob<T extends { id: string; state: string; createdAt: number }>(job: T): T {
  if (!OpaqueId.safeParse(job.id).success || !JOB_STATES.some(state => state === job.state) ||
      !Number.isSafeInteger(job.createdAt) || Math.abs(job.createdAt) > 8.64e15) throw new EvidenceError('invalid job record');
  return job;
}

type ScopedJob = NonNullable<ReturnType<typeof ownJob>>;

async function runCases(ctx: RunReadContext, job: ScopedJob) {
  const rows = await readRunEvidence(ctx, job);
  const results: RunCase[] = [];
  for (const row of rows) {
    if (row.snapshot && row.verdict && await readVerdictAttempts(ctx.store, job, row)) {
      results.push({ case: row.snapshot, verdict: row.verdict });
    }
  }
  return { rows, results };
}

// Only declared field names and array positions are diagnostic data. Zod
// messages and record keys can contain input text.
const manifestFields = new Set(('schemaVersion project target origin cases id test file title family operations method path query pair earlier later assertions renderSignal session loginPath fixture reset ready cleanup revision timing attemptDeadlineMs pendingTimeoutMs releaseGapMs budget controls confirmations').split(' '));

function validate(ctx: ToolContext): Result {
  const parsed = ManifestSchema.safeParse(ctx.manifest);
  if (!parsed.success) {
    return bounded({ valid: false, issues: parsed.error.issues.slice(0, 50).map(i => ({
      path: i.path.map((part, index) =>
        (typeof part === 'number' || (i.path[index - 1] !== 'query' && typeof part === 'string' && manifestFields.has(part))) ? String(part) : '*',
      ).join('.'),
      message: i.code === 'unrecognized_keys' ? 'unexpected field' : 'invalid value',
    })) });
  }
  if (parsed.data.project !== ctx.project) return bounded({ valid: false, issues: [{ path: 'project', message: 'manifest belongs to another project' }] });
  return bounded({ valid: true, issues: [], unsupported: parsed.data.cases.flatMap(c => { const code = supportCode(c); return code ? [{ caseId: c.id, code }] : []; }) });
}

function listRuns(ctx: ToolContext, input: { limit?: number; cursor?: { createdAt: number; jobId: string } }): Result {
  const limit = input.limit ?? 20;
  const matches = ctx.ledger.listJobs(ctx.project, { projectScope: ctx.projectScope, limit: limit + 1, ...(input.cursor ? { before: { createdAt: input.cursor.createdAt, id: input.cursor.jobId } } : {}) });
  const rows = matches.slice(0, limit).map(checkedJob);
  const last = rows.at(-1);
  return bounded({
    jobs: rows.map(j => ({ jobId: j.id, state: j.state, createdAt: new Date(j.createdAt).toISOString() })),
    nextCursor: matches.length > limit && last ? { createdAt: last.createdAt, jobId: last.id } : null,
  });
}

const NoInput = z.strictObject({});
const JobInput = z.strictObject({ jobId: OpaqueId });

export const TOOLS = {
  project_doctor: {
    description: 'Check static project readiness, read-only plan digests and grant status. No project code runs.',
    input: NoInput,
    handler(ctx: ToolContext): Promise<Result> {
      return Promise.resolve(bounded(projectDoctor(ctx.project, ctx.manifest, ctx.inspectProject)));
    },
  },

  workflow_list: {
    description: 'List the registered cases in this project with their support status. Static: nothing runs.',
    input: NoInput,
    handler(ctx: ToolContext): Promise<Result> {
      const m = manifestOf(ctx);
      if (!m) return Promise.resolve(fail('manifest-invalid', 'the project manifest does not validate; call workflow_validate'));
      return Promise.resolve(bounded({ project: m.project, cases: m.cases.map(c => ({
        caseId: c.id, family: c.family, unsupported: supportCode(c),
        operations: c.operations.map(o => ({ id: o.id, method: o.method, role: o.id === c.pair.earlier ? 'earlier' : o.id === c.pair.later ? 'later' : 'other' })),
        assertions: c.assertions,
      })) }));
    },
  },

  workflow_validate: {
    description: 'Validate the project manifest. Returns issues by field path; never runs project code.',
    input: NoInput,
    handler(ctx: ToolContext): Promise<Result> {
      return Promise.resolve(validate(ctx));
    },
  },

  run_list: {
    description: 'List this project\'s jobs, newest first. Pass the last row\'s cursor for the next page.',
    input: z.strictObject({ limit: z.number().int().min(1).max(50).optional(), cursor: z.strictObject({ createdAt: z.number().int(), jobId: OpaqueId }).optional() }),
    handler(ctx: ToolContext, input: { limit?: number; cursor?: { createdAt: number; jobId: string } }): Promise<Result> {
      return Promise.resolve(listRuns(ctx, input));
    },
  },

  coverage_get: {
    description: 'Funnel counts and the disposition of every case in a job, including cases that stopped early and why.',
    input: JobInput,
    async handler(ctx: RunReadContext, input: { jobId: string }): Promise<Result> {
      const job = ownJob(ctx, input.jobId);
      if (!job) return fail('not-found', 'no such job in this project');
      const { rows, results } = await runCases(ctx, job);
      const verdicts = new Map(results.map(r => [r.case.id, r.verdict]));
      const coverage = funnel(results.map(r => r.verdict));
      coverage.stages.requested = rows.length;
      return bounded({
        jobId: job.id, state: job.state, funnel: coverage,
        ...(rows.length === 0 ? { evidence: 'unavailable' } : {}),
        cases: rows.map(({ caseId, pending }) => {
          const v = verdicts.get(caseId);
          return v ? { caseId, disposition: v.disposition, stoppedAt: v.stoppedAt ?? null, code: v.code ?? null } :
            { caseId, disposition: pending ? 'pending' : 'unavailable', stoppedAt: null, code: null };
        }),
      });
    },
  },

  findings_list: {
    description: 'Confirmed findings of a job, kept apart from unscored outcomes (intermittent, timing-sensitive, suspected, inconclusive).',
    input: JobInput,
    async handler(ctx: RunReadContext, input: { jobId: string }): Promise<Result> {
      const job = ownJob(ctx, input.jobId);
      if (!job) return fail('not-found', 'no such job in this project');
      const { rows, results: runs } = await runCases(ctx, job);
      const unavailable = rows.filter(row => !row.pending && !runs.some(r => r.case.id === row.caseId)).map(row => row.caseId);
      return bounded({
        confirmed: runs.filter(r => r.verdict.disposition === 'confirmed').map(r => ({ caseId: r.case.id, violatedAssertion: r.verdict.violatedAssertion ?? null })),
        unscored: runs.filter(r => r.verdict.disposition !== 'confirmed').map(r => ({ caseId: r.case.id, disposition: r.verdict.disposition, code: r.verdict.code ?? null })),
        ...(unavailable.length ? { unavailable } : {}),
        ...(rows.length === 0 ? { evidence: 'unavailable' } : {}),
      });
    },
  },

  finding_get: {
    description: 'The sanitized report for one case of a job: disposition, stop code with remedy, counts and per-attempt validity.',
    input: z.strictObject({ jobId: OpaqueId, caseId: Slug }),
    async handler(ctx: RunReadContext, input: { jobId: string; caseId: string }): Promise<Result> {
      const job = ownJob(ctx, input.jobId);
      const run = job && (await readRunEvidence(ctx, job)).find(row => row.caseId === input.caseId);
      if (!job || !run) return fail('not-found', 'no such job or case in this project');
      if (run.pending) return fail('not-found', 'this case has no verdict in this job yet');
      const attempts = await readVerdictAttempts(ctx.store, job, run);
      if (!run.snapshot || !run.verdict || !attempts) return unavailable();
      return bounded(projectCaseReport(run.snapshot, run.verdict, attempts));
    },
  },

  evidence_get: {
    description: 'A sanitized summary of one attempt: role, validity, stop code and event counts. Raw events, paths and payloads are never returned.',
    input: z.strictObject({ jobId: OpaqueId, attemptId: OpaqueId }),
    async handler(ctx: RunReadContext, input: { jobId: string; attemptId: string }): Promise<Result> {
      const job = ownJob(ctx, input.jobId);
      const notFound = () => fail('not-found', 'no such attempt in this job');
      if (!job) return notFound();
      const indexed = ctx.ledger.attempts(job.id).some(entry => entry.attemptId === input.attemptId);
      const canHaveUnindexed = job.state !== 'completed' && TERMINAL_JOB_STATES.includes(job.state);
      if (!indexed && !canHaveUnindexed) return notFound();
      const runs = await readRunEvidence(ctx, job);
      const run = runs.find(row => row.attempts.some(entry => entry.attemptId === input.attemptId) ||
        (canHaveUnindexed && row.verdict?.attemptIds.includes(input.attemptId)));
      if (!run) return notFound();
      if (!run.snapshot) return unavailable();
      const entry = run.attempts.find(entry => entry.attemptId === input.attemptId);
      const first = run.attempts[0];
      let reference: Attempt | undefined;
      let a: Attempt | undefined;
      if (canHaveUnindexed && run.verdict) {
        const attempts = await readVerdictAttempts(ctx.store, job, run);
        reference = attempts?.[0];
        a = attempts?.find(attempt => attempt.attemptId === input.attemptId);
      } else if (entry && first) {
        reference = await readIndexedAttempt(ctx.store, job, first);
        a = entry === first ? reference : await readIndexedAttempt(ctx.store, job, entry);
      }
      if (!reference || !a) return unavailable();
      const r = assessAttempt(run.snapshot, a, reference.fixture.revision);
      const eventCounts: Record<string, number> = {};
      for (const e of a.eventLog.events) eventCounts[e.type] = (eventCounts[e.type] ?? 0) + 1;
      return bounded({
        attemptId: a.attemptId, caseId: a.caseId, role: a.role, pairIndex: a.pairIndex ?? null, schedule: a.schedule,
        durationMs: a.durationMs, valid: r.valid, outcome: r.valid ? r.outcome : null, code: r.valid ? null : r.code,
        observation: null, unmatchedRequests: r.unmatched, eventLog: a.eventLog.status, eventCounts,
      });
    },
  },

  runs_compare: {
    description: 'Compare two jobs of this project: new, persistent, absent (no longer reproduced) and unevaluable findings.',
    input: z.strictObject({ before: OpaqueId, after: OpaqueId }),
    async handler(ctx: ToolContext, input: { before: string; after: string }): Promise<Result> {
      const before = ownJob(ctx, input.before);
      const after = ownJob(ctx, input.after);
      if (!before || !after) return fail('not-found', 'both jobs must exist in this project');
      const previous = await runCases(ctx, before);
      const next = before.id === after.id ? previous : await runCases(ctx, after);
      const comparisons = new Map(compareRuns(previous.results, next.results).map(row => [row.caseId, row]));
      const cases = [...new Set([...previous.rows, ...next.rows].map(row => row.caseId))].sort();
      if (cases.length === 0) return bounded({ comparisons: [], status: 'unevaluable', reason: 'no stored case evidence' });
      const missing = new Set([previous, next].flatMap(side => side.rows.filter(row =>
        !side.results.some(r => r.case.id === row.caseId)).map(row => row.caseId)));
      const reason = before.state !== 'completed' || after.state !== 'completed' ? 'both jobs must complete' :
        !previous.rows.length || !next.rows.length ? 'a job has no stored case evidence' : null;
      return bounded({ comparisons: cases.map(caseId => {
        const row = comparisons.get(caseId);
        const unavailableReason = reason ?? (missing.has(caseId) ? 'case evidence is unavailable' : null);
        return row && !unavailableReason ? row : {
          caseId, status: 'unevaluable', before: row?.before ?? null, after: row?.after ?? null, reason: unavailableReason,
        };
      }) });
    },
  },
} as const;

export type ToolName = keyof typeof TOOLS;
export const JOB_READ_TOOLS = ['coverage_get', 'findings_list', 'finding_get', 'evidence_get'] as const;
export type JobReadTool = typeof JOB_READ_TOOLS[number];
const unavailable = () => fail('unavailable', 'stored results are unavailable');

/** Single entry point for a transport: validates input, then calls the handler. Never echoes raw input. */
export function callTool(ctx: RunReadContext, name: JobReadTool, rawInput: unknown): Promise<Result>;
export function callTool(ctx: ToolContext, name: string, rawInput: unknown): Promise<Result>;
export async function callTool(ctx: RunReadContext, name: string, rawInput: unknown): Promise<Result> {
  if (!Object.hasOwn(TOOLS, name)) return fail('not-found', 'unknown tool');
  const tool = TOOLS[name as ToolName];
  const parsed = tool.input.safeParse(rawInput === undefined ? {} : rawInput);
  if (!parsed.success) return fail('invalid-input', `input does not match the ${name} schema`);
  try { return await (tool.handler as (c: RunReadContext, i: unknown) => Promise<Result>)(ctx, parsed.data); }
  catch (error) {
    if (error instanceof EvidenceError || error instanceof SyntaxError || error instanceof z.ZodError ||
        (error instanceof Error && 'code' in error && typeof error.code === 'string')) return unavailable();
    throw error;
  }
}
