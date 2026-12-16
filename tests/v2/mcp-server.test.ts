import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { openEvidenceStore } from '../../src/v2/evidence/store.js';
import { openLedger, type Ledger } from '../../src/v2/ledger/ledger.js';
import { handleMessage, serveStdio, toolList } from '../../src/v2/mcp/server.js';
import { TOOLS, type ToolContext } from '../../src/v2/mcp/tools.js';
import { kase } from './fixtures.js';

let dir: string;
let ledger: Ledger;
let ctx: ToolContext;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ooo-mcp-server-'));
  ledger = openLedger(path.join(dir, 'ledger.sqlite'));
  ctx = { project: 'mealie', manifest: { schemaVersion: 1, project: 'mealie', target: { origin: 'http://127.0.0.1:9919' }, cases: [kase] }, ledger, store: openEvidenceStore(path.join(dir, 'evidence')) };
});
afterEach(async () => {
  ledger.close();
  await rm(dir, { recursive: true, force: true });
});

/** `id: null` sends a notification (no id). */
const rpc = (method: string, params?: unknown, id: number | null = 1) => JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, ...(params === undefined ? {} : { params }) });

describe('MCP stdio server', () => {
  it('negotiates the protocol and announces tools only', async () => {
    const r = await handleMessage(ctx, rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }), '9.9.9');
    expect(r).toMatchObject({ id: 1, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'outoforder', version: '9.9.9' } } });
    const old = await handleMessage(ctx, rpc('initialize', { protocolVersion: '1999-01-01' }), '1');
    expect(old).toMatchObject({ result: { protocolVersion: '2025-06-18' } });
  });

  it('lists every read-only tool with a JSON schema, and nothing that runs or approves', () => {
    const tools = toolList();
    expect(tools.map(t => t.name).sort()).toEqual(Object.keys(TOOLS).sort());
    for (const t of tools) {
      expect(t.inputSchema).toMatchObject({ type: 'object' });
      expect(t.annotations.readOnlyHint).toBe(true);
    }
    expect(tools.map(t => t.name).join(' ')).not.toMatch(/start|cancel|approve|grant|exec|delete|write|reset/);
  });

  it('calls a tool and wraps its result as text content', async () => {
    const r = await handleMessage(ctx, rpc('tools/call', { name: 'workflow_list', arguments: {} }), '1') as { result: { content: { text: string }[]; isError: boolean } };
    expect(r.result.isError).toBe(false);
    expect(JSON.parse(r.result.content[0]?.text ?? '')).toMatchObject({ project: 'mealie', cases: [{ caseId: kase.id }] });
  });

  it('reports bad input as a tool error, an unknown tool as a protocol error, and stays silent on notifications', async () => {
    const bad = await handleMessage(ctx, rpc('tools/call', { name: 'run_list', arguments: { limit: 'all' } }), '1') as { result: { isError: boolean } };
    expect(bad.result.isError).toBe(true);
    expect(await handleMessage(ctx, rpc('tools/call', { name: 'run_start', arguments: {} }), '1')).toMatchObject({ error: { code: -32602 } });
    expect(await handleMessage(ctx, rpc('resources/list'), '1')).toMatchObject({ error: { code: -32601 } });
    expect(await handleMessage(ctx, '{not json', '1')).toMatchObject({ error: { code: -32700 } });
    expect(await handleMessage(ctx, rpc('notifications/initialized', undefined, null), '1')).toBeNull();
  });

  it('serves newline-delimited JSON-RPC over streams, in order', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (d: Buffer) => { chunks.push(d.toString()); });
    const done = serveStdio(ctx, '1', { input, output });
    input.write(rpc('initialize', { protocolVersion: '2025-06-18' }, 1) + '\n');
    input.write(rpc('notifications/initialized', undefined, null) + '\n');
    input.write(rpc('tools/list', undefined, 2) + '\n');
    input.end();
    await done;
    const replies = chunks.join('').trim().split('\n').map(l => JSON.parse(l) as { id: number });
    expect(replies.map(r => r.id)).toEqual([1, 2]);
  });
});
