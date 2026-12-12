import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { close, launch } from '../src/engine/browser.js';
import { explore } from '../src/engine/explorer.js';
import type { Browser } from 'playwright';

let browser: Browser;
let server: Server;
let url: string;
let stateFile: string;

beforeAll(async () => {
  browser = await launch();
  server = createServer((req, res) => {
    const authed = (req.headers.cookie ?? '').includes('sid=ok');
    res.setHeader('content-type', 'text/html');
    res.end(authed ? '<button id="secret">Member action</button>' : '<button id="public">Sign up</button>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
  const dir = await mkdtemp(join(tmpdir(), 'ooo-'));
  stateFile = join(dir, 'state.json');
  await writeFile(stateFile, JSON.stringify({ cookies: [{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
}, 60_000);

afterAll(async () => {
  await close(browser);
  server.close();
});

describe('storageState sessions', () => {
  it('crawls logged-out without a session', async () => {
    const r = await explore(browser, url, { maxDepth: 0 });
    expect(r.actions.map((a) => a.label)).toContain('Sign up');
  });
  it('crawls as the logged-in user with a session', async () => {
    const r = await explore(browser, url, { maxDepth: 0, storageState: stateFile });
    expect(r.actions.map((a) => a.label)).toContain('Member action');
  });
});
