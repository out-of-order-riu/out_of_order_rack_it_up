/**
 * Read-only MCP tool handlers (plan §5). Transport-free: Person A's stdio server registers TOOLS.
 *
 * Boundaries:
 * - inputs are opaque IDs and small integers only: no URLs, paths, commands or free text;
 * - every handler sees only the project bound at startup; other projects' jobs are "not-found";
 * - outputs are built field by field, strings pass through sanitizeText, and the result size is capped;
 * - nothing here starts, cancels or changes a job, a grant or a fixture.
 */
import { z } from 'zod';
import { assessAttempt, funnel, supportCode } from '../domain/adjudicate.js';
import { compareRuns } from '../domain/history.js';
import { ManifestSchema, OpaqueId, Slug, type Case, type Manifest, type Verdict } from '../domain/schemas.js';
import type { EvidenceStore } from '../evidence/store.js';
import type { Ledger } from '../ledger/ledger.js';
import { projectCaseReport, sanitizeText } from '../projections/report.js';

export interface ToolContext {
  project: string;
  /** The project's manifest as read from disk; validated here, never trusted. */
  manifest: unknown;
  ledger: Ledger;
  store: EvidenceStore;
}

export const MAX_RESPONSE_BYTES = 64 * 1024;
type Result = { ok: true; data: unknown } | { ok: false; error: { code: 'invalid-input' | 'not-found' | 'manifest-invalid' | 'response-too-large'; message: string } };

const fail = (code: Extract<Result, { ok: false }>['error']['code'], message: string): Result => ({ ok: false, error: { code, message } });

function bounded(data: unknown): Result {
  const size = Buffer.byteLength(JSON.stringify(data));
  return size > MAX_RESPONSE_BYTES ? fail('response-too-large', `response would be ${size} bytes; narrow the request`) : { ok: true, data };
}

function manifestOf(ctx: ToolContext): Manifest | null {
  const parsed = ManifestSchema.safeParse(ctx.manifest);
  return parsed.success && parsed.data.project === ctx.project ? parsed.data : null;
}

function ownJob(ctx: ToolContext, jobId: string) {
  const job = ctx.ledger.getJob(jobId);
  return job && job.project === ctx.project ? job : undefined;
}

async function verdictsOf(ctx: ToolContext, jobId: string, cases: Case[]): Promise<{ case: Case; verdict: Verdict }[]> {
  const out: { case: Case; verdict: Verdict }[] = [];
  for (const c of cases) {
    try {
      out.push({ case: c, verdict: await ctx.store.readVerdict(jobId, c.id) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return out;
}

function validate(ctx: ToolContext): Result {
  const parsed = ManifestSchema.safeParse(ctx.manifest);
  if (!parsed.success) {
    return bounded({ valid: false, issues: parsed.error.issues.slice(0, 50).map(i => ({ path: i.path.map(String).join('.').slice(0, 200), message: sanitizeText(i.message, 200) })) });
  }
  if (parsed.data.project !== ctx.project) return bounded({ valid: false, issues: [{ path: 'project', message: 'manifest belongs to another project' }] });
  return bounded({ valid: true, issues: [], unsupported: parsed.data.cases.flatMap(c => { const code = supportCode(c); return code ? [{ caseId: c.id, code }] : []; }) });
}

function listRuns(ctx: ToolContext, input: { limit?: number; cursor?: { createdAt: number; jobId: string } }): Result {
  const limit = input.limit ?? 20;
  const rows = ctx.ledger.listJobs(ctx.project, { limit, ...(input.cursor ? { before: { createdAt: input.cursor.createdAt, id: input.cursor.jobId } } : {}) });
  const last = rows.at(-1);
  return bounded({
    jobs: rows.map(j => ({ jobId: j.id, state: j.state, createdAt: new Date(j.createdAt).toISOString() })),
    nextCursor: rows.length === limit && last ? { createdAt: last.createdAt, jobId: last.id } : null,
  });
}

const NoInput = z.strictObject({});
const JobInput = z.strictObject({ jobId: OpaqueId });

export const TOOLS = {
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
    async handler(ctx: ToolContext, input: { jobId: string }): Promise<Result> {
      const job = ownJob(ctx, input.jobId);
      if (!job) return fail('not-found', 'no such job in this project');
      const cases = await ctx.store.listCases(job.id);
      const runs = await verdictsOf(ctx, job.id, cases);
      return bounded({
        jobId: job.id, state: job.state, funnel: funnel(runs.map(r => r.verdict)),
        cases: cases.map(c => {
          const v = runs.find(r => r.case.id === c.id)?.verdict;
          return v ? { caseId: c.id, disposition: v.disposition, stoppedAt: v.stoppedAt ?? null, code: v.code ?? null } : { caseId: c.id, disposition: 'pending', stoppedAt: null, code: null };
        }),
      });
    },
  },

  findings_list: {
    description: 'Confirmed findings of a job, kept apart from unscored outcomes (intermittent, timing-sensitive, suspected, inconclusive).',
    input: JobInput,
    async handler(ctx: ToolContext, input: { jobId: string }): Promise<Result> {
      const job = ownJob(ctx, input.jobId);
      if (!job) return fail('not-found', 'no such job in this project');
      const runs = await verdictsOf(ctx, job.id, await ctx.store.listCases(job.id));
      return bounded({
        confirmed: runs.filter(r => r.verdict.disposition === 'confirmed').map(r => ({ caseId: r.case.id, violatedAssertion: r.verdict.violatedAssertion ?? null })),
        unscored: runs.filter(r => r.verdict.disposition !== 'confirmed').map(r => ({ caseId: r.case.id, disposition: r.verdict.disposition, code: r.verdict.code ?? null })),
      });
    },
  },

  finding_get: {
    description: 'The sanitized report for one case of a job: disposition, stop code with remedy, counts and per-attempt validity.',
    input: z.strictObject({ jobId: OpaqueId, caseId: Slug }),
    async handler(ctx: ToolContext, input: { jobId: string; caseId: string }): Promise<Result> {
      const job = ownJob(ctx, input.jobId);
      const c = job && (await ctx.store.listCases(job.id)).find(x => x.id === input.caseId);
      if (!job || !c) return fail('not-found', 'no such job or case in this project');
      const [run] = await verdictsOf(ctx, job.id, [c]);
      if (!run) return fail('not-found', 'this case has no verdict in this job yet');
      const { attempts } = await ctx.store.listAttempts(job.id);
      return bounded(projectCaseReport(c, run.verdict, attempts.filter(a => a.caseId === c.id)));
    },
  },

  evidence_get: {
    description: 'A sanitized summary of one attempt: role, validity, stop code and event counts. Raw events, paths and payloads are never returned.',
    input: z.strictObject({ jobId: OpaqueId, attemptId: OpaqueId }),
    async handler(ctx: ToolContext, input: { jobId: string; attemptId: string }): Promise<Result> {
      const job = ownJob(ctx, input.jobId);
      if (!job) return fail('not-found', 'no such job in this project');
      const { attempts } = await ctx.store.listAttempts(job.id);
      const a = attempts.find(x => x.attemptId === input.attemptId);
      const c = a && (await ctx.store.listCases(job.id)).find(x => x.id === a.caseId);
      if (!a || !c) return fail('not-found', 'no such attempt in this job');
      const caseAttempts = attempts.filter(x => x.caseId === c.id);
      const r = assessAttempt(c, a, caseAttempts[0]?.fixture.revision ?? null);
      const eventCounts: Record<string, number> = {};
      for (const e of a.eventLog.events) eventCounts[e.type] = (eventCounts[e.type] ?? 0) + 1;
      return bounded({
        attemptId: a.attemptId, caseId: a.caseId, role: a.role, pairIndex: a.pairIndex ?? null, schedule: a.schedule,
        durationMs: a.durationMs, valid: r.valid, outcome: r.valid ? r.outcome : null, code: r.valid ? null : r.code,
        observation: r.valid ? null : sanitizeText(r.observation), unmatchedRequests: r.unmatched, eventLog: a.eventLog.status, eventCounts,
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
      // Each side uses the case definitions that job actually ran, so a changed contract is visible.
      const side = async (jobId: string) => verdictsOf(ctx, jobId, await ctx.store.listCases(jobId));
      return bounded({ comparisons: compareRuns(await side(before.id), await side(after.id)) });
    },
  },
} as const;

export type ToolName = keyof typeof TOOLS;

/** Single entry point for a transport: validates input, then calls the handler. Never echoes raw input. */
export async function callTool(ctx: ToolContext, name: string, rawInput: unknown): Promise<Result> {
  if (!Object.hasOwn(TOOLS, name)) return fail('not-found', 'unknown tool');
  const tool = TOOLS[name as ToolName];
  const parsed = tool.input.safeParse(rawInput ?? {});
  if (!parsed.success) return fail('invalid-input', `input does not match the ${name} schema`);
  return (tool.handler as (c: ToolContext, i: unknown) => Promise<Result>)(ctx, parsed.data);
}
