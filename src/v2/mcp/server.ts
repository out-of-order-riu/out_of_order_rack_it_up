import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ErrorCode, ListToolsRequestSchema, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Readable, Writable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { z } from 'zod';
import { StdioTransport } from './stdio.js';
import { readProjectTool } from '../coordinator/readEndpoint.js';
import { TOOLS, type ToolContext } from './tools.js';

function toolList() {
  return Object.entries(TOOLS).map(([name, tool]) => {
    const { $schema: _ignored, ...inputSchema } = z.toJSONSchema(tool.input);
    return { name, description: tool.description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } };
  });
}

const ToolParams = z.object({ name: z.string().max(100), arguments: z.unknown().optional() });
const MAX_ACTIVE_READS = 16;

function toolError(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message }) }] };
}

export async function serveStdio(ctx: ToolContext, version: string, io: { input: Readable; output: Writable } = { input: process.stdin, output: process.stdout }): Promise<void> {
  // The low-level SDK API lets the same registry own discovery, dispatch and validation.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const server = new Server({ name: 'outoforder', version }, {
    capabilities: { tools: { listChanged: false } },
    instructions: 'Read-only OutOfOrder V2 results for one project. The developer manages runs and approvals in the terminal.',
  });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: toolList() }));
  const reads = new Set<Promise<CallToolResult>>();
  // The SDK's tools/call wrapper requires an arguments object. Dispatch via the SDK's
  // fallback so the shared validator can return its normal tool error for any bad value.
  server.fallbackRequestHandler = async (request, { signal }) => {
    if (request.method !== 'tools/call') throw new McpError(ErrorCode.MethodNotFound, 'method not found');
    const call = ToolParams.safeParse(request.params);
    if (!call.success) throw new McpError(ErrorCode.InvalidParams, 'invalid params');
    if (!Object.hasOwn(TOOLS, call.data.name)) throw new McpError(ErrorCode.InvalidParams, 'unknown tool');
    if (signal.aborted) throw new McpError(ErrorCode.ConnectionClosed, 'request cancelled');
    if (reads.size >= MAX_ACTIVE_READS) return toolError('busy', 'too many active reads');

    const read = (async (): Promise<CallToolResult> => {
      const result = await readProjectTool(ctx, call.data.name, call.data.arguments, signal);
      if (!result.ok) return toolError(result.error.code, result.error.message);
      const data = result.data;
      return { isError: false, content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
    })();
    reads.add(read);
    try { return await read; }
    catch { throw new McpError(ErrorCode.InternalError, 'internal error'); }
    finally { reads.delete(read); }
  };

  const transport = new StdioTransport(io.input, io.output);
  try {
    await server.connect(transport);
    await transport.ended;
    // EOF half-closes stdin. Let the SDK dispatch the final frame and finish replies
    // before closing. A broken connection closes immediately and aborts SDK replies.
    await setImmediate();
    await Promise.allSettled(reads);
    await setImmediate();
    await transport.flush();
    if (transport.failed) throw new Error('MCP stream failed');
  } finally {
    await transport.close();
  }
}
