/**
 * MCP stdio transport: newline-delimited JSON-RPC 2.0 on stdin/stdout. Exposes TOOLS through callTool only,
 * so the server is read-only by construction: there is no tool that starts, cancels or approves anything.
 * Logs go to stderr; stdout carries protocol messages only.
 */
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import { callTool, TOOLS, type ToolContext } from './tools.js';

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_LINE_BYTES = 1024 * 1024;

const Message = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.string().max(200), z.number()]).optional(), method: z.string().max(100), params: z.unknown().optional() });

export function toolList() {
  return Object.entries(TOOLS).map(([name, tool]) => {
    const { $schema: _ignored, ...inputSchema } = z.toJSONSchema(tool.input) as Record<string, unknown>;
    return { name, description: tool.description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } };
  });
}

export async function handleMessage(ctx: ToolContext, raw: string, version: string): Promise<object | null> {
  let json: unknown;
  try { json = JSON.parse(raw); } catch { return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }; }
  const parsed = Message.safeParse(json);
  if (!parsed.success) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request' } };
  const { id, method, params } = parsed.data;
  if (id === undefined) return null; // notifications (initialized, cancelled) need no reply
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result });
  const error = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

  switch (method) {
    case 'initialize': {
      const asked = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const protocolVersion = typeof asked === 'string' && SUPPORTED_PROTOCOLS.includes(asked) ? asked : SUPPORTED_PROTOCOLS[0];
      return reply({
        protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'outoforder', version },
        instructions: 'Read-only OutOfOrder V2 results for one project. Starting, cancelling or approving runs is done by the developer in a terminal, never through this server.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: toolList() });
    case 'tools/call': {
      const call = z.object({ name: z.string().max(100), arguments: z.unknown().optional() }).safeParse(params);
      if (!call.success) return error(-32602, 'invalid params');
      let result: Awaited<ReturnType<typeof callTool>>;
      try { result = await callTool(ctx, call.data.name, call.data.arguments ?? {}); } catch { return error(-32603, 'internal error'); }
      if (!result.ok && result.error.code === 'not-found' && !Object.hasOwn(TOOLS, call.data.name)) return error(-32602, 'unknown tool');
      return reply({ content: [{ type: 'text', text: JSON.stringify(result.ok ? result.data : result.error) }], isError: !result.ok });
    }
    default:
      return error(-32601, 'method not found');
  }
}

export function serveStdio(ctx: ToolContext, version: string, io: { input: Readable; output: Writable } = { input: process.stdin, output: process.stdout }): Promise<void> {
  const lines = createInterface({ input: io.input, crlfDelay: Infinity });
  let queue = Promise.resolve();
  lines.on('line', line => {
    if (!line.trim()) return;
    // One message at a time, in order; an oversized line is refused without parsing.
    queue = queue.then(async () => {
      const response = Buffer.byteLength(line) > MAX_LINE_BYTES
        ? { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'message too large' } }
        : await handleMessage(ctx, line, version).catch(() => ({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'internal error' } }));
      if (response) io.output.write(JSON.stringify(response) + '\n');
    });
  });
  return new Promise(resolve => { lines.on('close', () => { void queue.then(resolve); }); });
}
