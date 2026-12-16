import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { openEvidenceStore } from '../../src/v2/evidence/store.js';
import { openLedger } from '../../src/v2/ledger/ledger.js';
import { serveStdio } from '../../src/v2/mcp/server.js';
import type { ToolContext } from '../../src/v2/mcp/tools.js';
import { DIGEST, kase } from './fixtures.js';

let dir: string;
let ctx: ToolContext;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ooo-mcp-server-'));
  ctx = {
    project: 'mealie', projectScope: DIGEST, inspectProject: () => [],
    manifest: { schemaVersion: 1, project: 'mealie', target: { origin: 'http://127.0.0.1:9919' }, cases: [kase] },
    ledger: openLedger(path.join(dir, 'ledger.sqlite')), store: openEvidenceStore(path.join(dir, 'evidence')),
  };
});
afterEach(async () => {
  ctx.ledger.close();
  await rm(dir, { recursive: true, force: true });
});

const rpc = (id: number | undefined, method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const init = (version: string) => rpc(1, 'initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1' } });
const call = (id: number, name: string, args?: unknown) => rpc(id, 'tools/call', { name, arguments: args });

function session() {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on('data', (chunk: Buffer) => { lines.push(chunk.toString()); });
  const done = serveStdio(ctx, '9.9.9', { input, output });
  return {
    input, output, lines, done,
    send: (line: string) => input.write(line + '\n'),
    replies: () => lines.map(line => JSON.parse(line) as { id?: number; result?: unknown; error?: unknown }),
    finish: async () => { input.end(); await done; },
  };
}

it.each([
  ['2025-11-25', '2025-11-25', true],
  ['2025-06-18', '2025-06-18', true],
  ['2024-11-05', '2024-11-05', false],
  ['1999-01-01', '2025-11-25', true],
])('negotiates %s and serves matching JSON text and structured results where supported', async (requested, negotiated, structured) => {
  const client = session();
  client.send(init(requested));
  await setImmediate();
  client.send(rpc(undefined, 'notifications/initialized'));
  client.send(rpc(2, 'ping'));
  client.send(call(3, 'workflow_list'));
  await client.finish();

  const data = { project: 'mealie', cases: [{ caseId: kase.id }] };
  const [hello, ping, read] = client.replies();
  expect(hello).toMatchObject({ id: 1, result: { protocolVersion: negotiated, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'outoforder', version: '9.9.9' } } });
  expect(ping).toMatchObject({ id: 2, result: {} });
  expect(read).toMatchObject({ id: 3, result: { isError: false, content: [{ type: 'text' }] } });
  const result = read?.result as { content: { text: string }[]; structuredContent?: object };
  const parsed: unknown = JSON.parse(result.content[0]?.text ?? '');
  expect(parsed).toMatchObject(data);
  expect(result.structuredContent).toEqual(structured ? parsed : undefined);
  expect(client.lines).toHaveLength(3);
});

it('handles malformed frames, unsupported requests and bad schemas without leaking input', async () => {
  const secret = 'private-path-and-token-792';
  ctx.inspectProject = () => { throw new Error(secret); };
  const client = session();
  client.send(init('2025-11-25'));
  await setImmediate();
  client.send(rpc(undefined, 'notifications/initialized'));
  client.send('{bad json ' + secret);
  client.send(JSON.stringify({ jsonrpc: '1.0', id: secret, method: 'ping' }));
  client.send(rpc(2, 'resources/list'));
  client.send(call(3, 'run_start'));
  client.send(call(4, 'run_list', { limit: secret }));
  client.send(call(5, 'project_doctor', null));
  client.send(call(6, 'project_doctor'));
  client.send(rpc(7, 'initialize', { clientInfo: { unexpected: secret } }));
  client.send(rpc(8, 'ping'));
  await client.finish();

  const replies = client.replies();
  expect(replies.filter(reply => reply.id === undefined)).toEqual([
    { jsonrpc: '2.0', error: { code: -32700, message: 'parse error' } },
    { jsonrpc: '2.0', error: { code: -32600, message: 'invalid request' } },
  ]);
  for (const [id, code] of [[2, -32601], [3, -32602], [6, -32603], [7, -32602]]) {
    expect(replies.find(r => r.id === id)).toMatchObject({ error: { code } });
  }
  for (const id of [4, 5]) {
    const invalid = replies.find(r => r.id === id);
    expect(invalid).toMatchObject({ result: { isError: true } });
    expect(JSON.stringify(invalid)).toContain('invalid-input');
  }
  expect(replies.find(r => r.id === 8)).toMatchObject({ result: {} });
  expect(client.lines.join('')).not.toContain(secret);
});

it('accepts byte-exact CRLF input and rejects a multibyte overflow before its newline', async () => {
  const client = session();
  const ping = rpc(2, 'ping');
  const budget = 1024 * 1024;
  client.send(init('2025-11-25'));
  client.input.write(ping + ' '.repeat(budget - ping.length) + '\r');
  client.input.write('\n');

  const wide = Buffer.from('€'.repeat(Math.ceil(budget / 3)));
  client.input.write(wide.subarray(0, budget - 1));
  expect(client.lines.join('')).not.toContain('message too large');
  client.input.write(wide.subarray(budget - 1));
  expect(client.lines.join('')).toContain('message too large');
  client.input.write(wide.subarray(0, 100));
  client.input.write('\n');
  client.input.write(Buffer.from([0xff, 10]));
  client.send(rpc(3, 'ping'));
  await client.finish();

  const replies = client.replies();
  expect(replies.filter(r => r.id === undefined)).toEqual([
    { jsonrpc: '2.0', error: { code: -32600, message: 'message too large' } },
    { jsonrpc: '2.0', error: { code: -32700, message: 'parse error' } },
  ]);
  for (const id of [2, 3]) expect(replies.find(r => r.id === id)).toMatchObject({ result: {} });
});

it('bounds both the handler payload and the escaped wire result', async () => {
  const fixture = { caseId: '', supportCode: null, code: null, runner: 'compatible', missingContracts: [], planDigest: null, grant: 'unchecked' } as const;
  ctx.inspectProject = () => [{ ...fixture, missingContracts: [], caseId: '"\\€'.repeat(9000) }];
  const client = session();
  client.send(init('2025-11-25'));
  await setImmediate();
  client.send(call(2, 'project_doctor'));
  await setImmediate();
  ctx.inspectProject = () => [{ ...fixture, missingContracts: [], caseId: '"\\€'.repeat(10000) }];
  client.send(call(3, 'project_doctor'));
  await client.finish();

  const line = client.lines.find(line => (JSON.parse(line) as { id: number }).id === 2) ?? '';
  expect(Buffer.byteLength(line)).toBeGreaterThan(2 * 64 * 1024);
  expect(Buffer.byteLength(line)).toBeLessThanOrEqual(256 * 1024);
  const reply = JSON.parse(line) as { result: { content: { text: string }[]; structuredContent: unknown } };
  const serialized = reply.result.content[0]?.text ?? '';
  expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(64 * 1024);
  expect(JSON.parse(serialized)).toEqual(reply.result.structuredContent);
  const oversized = client.replies().find(r => r.id === 3);
  expect(oversized).toMatchObject({ result: { isError: true } });
  expect(JSON.stringify(oversized)).toContain('response-too-large');
});

it.each(['cancel', 'disconnect', 'eof'] as const)('handles %s during a pending read without changing the job', async action => {
  const { job } = ctx.ledger.createJob({ project: ctx.project, projectScope: ctx.projectScope, planDigest: DIGEST, requestKey: 'mcp-read' });
  let started!: () => void;
  let release!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  ctx.store.listCases = async () => { started(); await pending; return []; };
  const client = session();
  client.send(init('2025-11-25'));
  client.send(rpc(undefined, 'notifications/initialized'));
  client.send(call(2, 'coverage_get', { jobId: job.id }));
  await reading;
  try {
    if (action === 'cancel') {
      client.send(rpc(undefined, 'notifications/cancelled', { requestId: 2 }));
      await setImmediate();
      client.send(call(3, 'run_list'));
      await setImmediate();
      expect(client.replies().find(r => r.id === 3)).toMatchObject({ result: { isError: false } });
    } else if (action === 'disconnect') {
      client.output.destroy();
      await setImmediate();
    } else {
      client.input.end();
      await setImmediate();
    }
  } finally {
    release();
    await client.finish();
  }
  expect(client.replies().some(r => r.id === 2)).toBe(action === 'eof');
  expect(ctx.ledger.getJob(job.id)?.state).toBe(job.state);
});
