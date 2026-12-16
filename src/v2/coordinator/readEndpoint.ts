import { createHash } from 'node:crypto';
import { z } from 'zod';
import { OpaqueId, Sha256, TERMINAL_JOB_STATES } from '../domain/schemas.js';
import { callTool, JOB_READ_TOOLS, TOOLS, type Result, type RunReadContext, type ToolContext } from '../mcp/tools.js';
import { exchangeReadFrame, listenUnix, removeStaleReadSocket, REQUEST_BYTES, type ReadEndpoint } from './readWire.js';

export const READ_LEASE_PREFIX = 'read-v1-';
const VERSION = 1;
const Request = z.strictObject({
  version: z.literal(VERSION), projectScope: Sha256, jobId: OpaqueId,
  tool: z.enum(JOB_READ_TOOLS), input: z.record(z.string(), z.unknown()),
});
const Response = z.strictObject({
  version: z.literal(VERSION),
  result: z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), data: z.record(z.string(), z.unknown()) }),
    z.strictObject({ ok: z.literal(false), error: z.strictObject({
      code: z.enum(['invalid-input', 'not-found', 'manifest-invalid', 'response-too-large', 'unavailable']),
      message: z.string().max(256),
    }) }),
  ]),
});

const decoder = new TextDecoder('utf-8', { fatal: true });
function parse(frame: Buffer): unknown {
  try { return JSON.parse(decoder.decode(frame)) as unknown; }
  catch { return null; }
}

export const readEndpointName = (scope: string, jobId: string) =>
  'outoforder-v2-' + createHash('sha256').update(scope + ':' + jobId).digest('hex').slice(0, 32);

export function removeRecoveredEndpoint(scope: string, jobId: string) {
  removeStaleReadSocket(readEndpointName(scope, jobId));
}

export async function startReadEndpoint(ctx: RunReadContext, jobId: string, ownsLease: () => boolean): Promise<ReadEndpoint> {
  const address = readEndpointName(ctx.projectScope, jobId);
  let active = 0;
  let closing = false;
  const isOpen = () => !closing && ownsLease();
  const read = async (frame: Buffer): Promise<string> => {
    if (closing || active >= 16 || frame.length > REQUEST_BYTES) return 'null\n';
    const request = Request.safeParse(parse(frame));
    if (!request.success || request.data.projectScope !== ctx.projectScope || request.data.jobId !== jobId ||
        request.data.input.jobId !== jobId) return 'null\n';
    active++;
    try {
      if (!isOpen()) return 'null\n';
      const result = await callTool(ctx, request.data.tool, request.data.input);
      if (!isOpen()) return 'null\n';
      return JSON.stringify({ version: VERSION, result }) + '\n';
    } catch { return 'null\n'; }
    finally { active--; }
  };
  const endpoint = process.platform === 'win32'
    ? await (await import('./windowsPipe.js')).listenWindows(address, read)
    : await listenUnix(address, read);
  return { close() { closing = true; endpoint.close(); } };
}

/** Discover through the scoped ledger. Only a ready lease advertises a live read endpoint. */
export async function readProjectTool(ctx: ToolContext, tool: string, rawInput: unknown, signal?: AbortSignal): Promise<Result> {
  signal?.throwIfAborted();
  for (const jobTool of JOB_READ_TOOLS) {
    if (tool !== jobTool) continue;
    const input = TOOLS[jobTool].input.safeParse(rawInput);
    if (!input.success) break;
    const { jobId } = input.data;
    const job = ctx.ledger.getJob(jobId);
    if (!job || job.projectScope !== ctx.projectScope || job.project !== ctx.project) break;
    const attached = () => ctx.ledger.liveLease(ctx.project, jobId)?.startsWith(READ_LEASE_PREFIX);
    if (TERMINAL_JOB_STATES.includes(job.state) || !attached()) break;
    const request = JSON.stringify({ version: VERSION, projectScope: ctx.projectScope, jobId, tool, input: input.data }) + '\n';
    const reply = await exchangeReadFrame(readEndpointName(ctx.projectScope, jobId), request, signal);
    signal?.throwIfAborted();
    if (reply) {
      const parsed = Response.safeParse(parse(reply));
      if (parsed.success) return parsed.data.result;
    }
    // A read crossing lease release or terminal completion can use the durable projection.
    const current = ctx.ledger.getJob(jobId);
    if (current && !TERMINAL_JOB_STATES.includes(current.state) && attached()) {
      return { ok: false, error: { code: 'unavailable', message: 'active coordinator read is unavailable; retry the request' } };
    }
    break;
  }
  return callTool(ctx, tool, rawInput);
}
