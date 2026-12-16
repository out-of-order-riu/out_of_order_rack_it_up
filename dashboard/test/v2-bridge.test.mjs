import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBridge } from '../server/bridge.mjs';

// V2 results need node:sqlite (Node 24+) and a built dist/v2; skip visibly otherwise.
const sqlite = await import('node:sqlite').then(() => true, () => false);

test('V2 results route is read-only, origin-checked and off unless the operator sets a manifest', { skip: !sqlite && 'needs Node 24 (node:sqlite)' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'outoforder-v2-bridge-'));
  const previousHome = process.env.OUTOFORDER_HOME;
  process.env.OUTOFORDER_HOME = join(root, 'home');
  const manifest = join(root, 'outoforder.v2.json');
  await writeFile(manifest, JSON.stringify({ schemaVersion: 1, project: 'demo', target: { origin: 'http://127.0.0.1:19940' }, cases: [{
    id: 'search', test: { file: 'a.spec.ts', title: 'search' }, family: 'read-pair-reorder',
    operations: [{ id: 'a', method: 'GET', path: '/s', query: { q: 'a' } }, { id: 'b', method: 'GET', path: '/s', query: { q: 'b' } }],
    pair: { earlier: 'a', later: 'b' }, assertions: ['latest'],
    fixture: { reset: ['node', '-e', '0'], ready: ['node', '-e', '0'], cleanup: ['node', '-e', '0'] },
    timing: { attemptDeadlineMs: 60000, pendingTimeoutMs: 5000, releaseGapMs: 0 }, budget: { controls: 3, confirmations: 3 },
  }] }));
  const on = createBridge({ port: 0, v2Manifest: manifest });
  const off = createBridge({ port: 0, v2Manifest: '' });
  await on.listen();
  await off.listen();
  try {
    const base = `http://127.0.0.1:${on.server.address().port}`;
    const call = (name, body = {}, origin = base, method = 'POST') => fetch(`${base}/api/v2/tools/${name}`, { method, headers: { origin, 'content-type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });

    const listed = await call('workflow_list');
    assert.equal(listed.status, 200);
    assert.deepEqual((await listed.json()).data.cases.map(c => c.caseId), ['search']);
    assert.deepEqual((await (await call('run_list', { limit: 5 })).json()).data.jobs, []);

    assert.equal((await call('workflow_list', {}, 'http://evil.example')).status, 403);
    assert.equal((await call('workflow_list', {}, base, 'GET')).status, 405);
    assert.equal((await call('run_start')).status, 404);
    assert.equal((await call('coverage_get', { jobId: '../../etc' })).status, 400);

    const offBase = `http://127.0.0.1:${off.server.address().port}`;
    const disabled = await fetch(`${offBase}/api/v2/tools/workflow_list`, { method: 'POST', headers: { origin: offBase, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(disabled.status, 404);
    assert.match((await disabled.json()).error, /OUTOFORDER_V2_MANIFEST/);
  } finally {
    await on.close();
    await off.close();
    if (previousHome === undefined) delete process.env.OUTOFORDER_HOME; else process.env.OUTOFORDER_HOME = previousHome;
    await rm(root, { recursive: true, force: true });
  }
});
