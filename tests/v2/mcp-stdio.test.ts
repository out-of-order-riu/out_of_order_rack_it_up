// The real `outoforder test mcp` process over stdio, the way an MCP client (Claude Code, Codex, …) starts it.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

let home: string;
beforeAll(() => { home = mkdtempSync(path.join(tmpdir(), 'ooo-mcp-stdio-')); });
afterAll(() => { rmSync(home, { recursive: true, force: true }); });

it('answers initialize, tools/list and tools/call on stdout and nothing else', async () => {
  const cli = path.resolve('src/engine/cli.ts');
  const manifest = path.resolve('adapters/playwright/outoforder.v2.json');
  const child = spawn(process.execPath, ['--import', 'tsx', cli, 'test', 'mcp', '--manifest', manifest], {
    env: { ...process.env, OUTOFORDER_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const replies = new Map<number, unknown>();
  const lines: string[] = [];
  createInterface({ input: child.stdout }).on('line', l => {
    lines.push(l);
    const m = JSON.parse(l) as { id: number };
    replies.set(m.id, m);
  });
  const send = (m: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  send({ id: 3, method: 'tools/call', params: { name: 'workflow_list', arguments: {} } });
  send({ id: 4, method: 'tools/call', params: { name: 'run_list', arguments: {} } });
  child.stdin.end();
  await new Promise(resolve => child.on('close', resolve));

  expect(lines.every(l => l.startsWith('{"jsonrpc":"2.0"'))).toBe(true);
  expect(replies.get(1)).toMatchObject({ result: { serverInfo: { name: 'outoforder' }, capabilities: { tools: {} } } });
  expect((replies.get(2) as { result: { tools: unknown[] } }).result.tools).toHaveLength(8);
  const listed = JSON.parse((replies.get(3) as { result: { content: { text: string }[] } }).result.content[0]?.text ?? '') as { project: string };
  expect(listed.project).toBe('local-search');
  expect(replies.get(4)).toMatchObject({ result: { isError: false } });
}, 60_000);
