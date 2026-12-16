// The real `outoforder test mcp` process over stdio, the way an MCP client (Claude Code, Codex, …) starts it.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const manifest = path.resolve('adapters/playwright/outoforder.v2.json');
const args = (file = manifest) => ['--import', 'tsx', path.resolve('src/engine/cli.ts'), 'test', 'mcp', '--manifest', file];
const toolNames = [
  'coverage_get', 'evidence_get', 'finding_get', 'findings_list', 'project_doctor', 'run_list',
  'runs_compare', 'workflow_list', 'workflow_validate',
];

function stderrSummary(stderr: string): string {
  if (/uv_os_get_passwd returned ENOMEM/.test(stderr)) return 'Windows account lookup failed (uv_os_get_passwd ENOMEM)';
  if (/\bERR_MODULE_NOT_FOUND\b/.test(stderr)) return 'a required module could not be loaded (ERR_MODULE_NOT_FOUND)';
  return stderr.trim() ? 'unclassified output (redacted)' : 'empty';
}

let home: string;
beforeAll(() => { home = mkdtempSync(path.join(tmpdir(), 'ooo-mcp-stdio-')); });
afterAll(() => { rmSync(home, { recursive: true, force: true }); });

it('reports known startup failures without including private stderr', () => {
  const privateText = 'private-project-path and token=planted-secret';
  expect(stderrSummary(`${privateText}\nuv_os_get_passwd returned ENOMEM`))
    .toBe('Windows account lookup failed (uv_os_get_passwd ENOMEM)');
  expect(stderrSummary(`ERR_MODULE_NOT_FOUND: ${privateText}`))
    .toBe('a required module could not be loaded (ERR_MODULE_NOT_FOUND)');
  expect(stderrSummary(privateText)).toBe('unclassified output (redacted)');
  expect(stderrSummary('')).toBe('empty');
});

it('answers initialize, tools/list and tools/call on stdout and nothing else', async () => {
  const child = spawn(process.execPath, args(), {
    env: { ...process.env, OUTOFORDER_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines: string[] = [];
  createInterface({ input: child.stdout }).on('line', line => lines.push(line));
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk.slice(0, 4096 - stderr.length);
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', () => { reject(new Error('Could not launch the MCP child process')); });
    child.once('close', (code, signal) => { resolve({ code, signal }); });
  });
  let stdinFailed = false;
  child.stdin.on('error', () => { stdinFailed = true; });
  const send = (m: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  send({ id: 3, method: 'tools/call', params: { name: 'workflow_list', arguments: {} } });
  send({ id: 4, method: 'tools/call', params: { name: 'run_list', arguments: {} } });
  send({ id: 5, method: 'tools/call', params: { name: 'project_doctor', arguments: {} } });
  child.stdin.end();
  const { code, signal } = await closed;
  const diagnostic = `MCP child exit code ${code}, signal ${signal}, stderr ${stderrSummary(stderr)}`;
  expect(code, diagnostic).toBe(0);
  expect(signal, diagnostic).toBeNull();
  expect(stdinFailed, diagnostic).toBe(false);
  expect(lines.length, diagnostic).toBeGreaterThan(0);

  const replies = new Map<number, unknown>();
  for (const line of lines) {
    let reply: { jsonrpc: string; id: number };
    try {
      reply = JSON.parse(line) as typeof reply;
    } catch {
      throw new Error('MCP stdout contained invalid JSON');
    }
    expect(reply.jsonrpc, 'MCP stdout contained a non-protocol line').toBe('2.0');
    replies.set(reply.id, reply);
  }
  expect(replies.get(1), diagnostic).toMatchObject({ result: { serverInfo: { name: 'outoforder' }, capabilities: { tools: {} } } });
  const tools = (replies.get(2) as { result: { tools: { name: string; inputSchema: object; annotations: object }[] } }).result.tools;
  expect(tools.map(tool => tool.name).sort()).toEqual(toolNames);
  for (const tool of tools) {
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
  }
  expect(tools.find(tool => tool.name === 'project_doctor')?.inputSchema).toMatchObject({ properties: {} });
  const listed = JSON.parse((replies.get(3) as { result: { content: { text: string }[] } }).result.content[0]?.text ?? '') as { project: string };
  expect(listed.project).toBe('local-search');
  const doctor = replies.get(5) as { result: { isError: boolean; content: { text: string }[] } };
  expect(doctor.result.isError).toBe(false);
  expect(JSON.parse(doctor.result.content[0]?.text ?? '')).toMatchObject({
    schemaVersion: 1, project: 'local-search', manifestValid: true, chromium: 'unchecked',
  });
  expect(replies.get(4)).toMatchObject({ result: { isError: false } });
}, 60_000);

it('supports an official SDK client and reconnects in a new process', async () => {
  const clientHome = mkdtempSync(path.join(home, 'sdk client '));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const transport = new StdioClientTransport({
      command: process.execPath, args: args(), stderr: 'pipe', env: { OUTOFORDER_HOME: clientHome },
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8', 0, 4096 - stderr.length); });
    const client = new Client({ name: 'g2-stdio-smoke', version: '1' });
    try {
      try { await client.connect(transport); }
      catch { throw new Error(`SDK client initialization failed, stderr ${stderrSummary(stderr)}`); }
      expect(client.getServerVersion()).toMatchObject({ name: 'outoforder' });
      expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual(toolNames);
      await client.ping();
      const doctor = await client.callTool({ name: 'project_doctor' });
      expect(doctor).toMatchObject({ isError: false, structuredContent: { project: 'local-search', manifestValid: true } });
      expect(await client.callTool({ name: 'run_list' })).toMatchObject({ isError: false, structuredContent: { jobs: [] } });
      await expect(client.callTool({ name: 'run_start' })).rejects.toMatchObject({ code: -32602 });
    } finally {
      await client.close();
    }
  }
}, 60_000);

it('redacts manifest loading, schema and ledger startup failures', async () => {
  const secret = 'planted-private-path-and-value';
  const missing = path.join(home, secret, 'missing.json');
  const malformed = path.join(home, 'malformed.json');
  const invalid = path.join(home, 'invalid.json');
  const badHome = path.join(home, secret);
  writeFileSync(malformed, secret);
  writeFileSync(invalid, JSON.stringify({ project: `invalid slug ${secret}`, [secret]: true }));
  mkdirSync(path.join(badHome, 'ledger.sqlite'), { recursive: true });
  const run = promisify(execFile);

  await Promise.all([
    [missing, home], [malformed, home], [invalid, home], [manifest, badHome],
  ].map(async ([file, storage]) => {
    const execution = run(process.execPath, args(file), {
      env: { ...process.env, OUTOFORDER_HOME: storage }, timeout: 15000,
    });
    execution.child.stdin?.end();
    const failed: unknown = await execution.catch((error: unknown) => error);
    const result = failed as { code?: unknown; stdout?: string; stderr?: string };
    const diagnostic = `exit code ${String(result.code)}, stderr ${stderrSummary(result.stderr ?? '')}`;
    expect(result.code, diagnostic).toBe(1);
    expect(result.stdout?.length, diagnostic).toBe(0);
    expect(result.stderr?.includes('MCP results are unavailable.'), diagnostic).toBe(true);
    expect(result.stderr?.includes(secret), diagnostic).toBe(false);
  }));
}, 60_000);
