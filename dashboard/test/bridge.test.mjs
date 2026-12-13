import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { startDemo } from '../../demo-app/src/server.mjs';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBridge, validateTarget, scannerEnvironment, presetArgs, guidedArgs, reviewedPlan } from '../server/bridge.mjs';

test('scanner inherits configured Chromium or falls back to the existing local install', async () => {
  const root = await mkdtemp(join(tmpdir(), 'outoforder-browser-env-'));
  try {
    const missing = join(root, 'missing');
    const configured = { PLAYWRIGHT_BROWSERS_PATH: 'C:/custom-browser' };
    assert.equal(scannerEnvironment(configured, missing, root), configured);
    const defaultInstalled = join(root, 'browser.exe');
    await writeFile(defaultInstalled, '');
    const clean = { TEST_SETTING: 'kept' };
    const configuredAdvisor = { ...clean, ADAPTION_API_KEY: 'private', GROQ_API_KEY: 'private' };
    assert.deepEqual(scannerEnvironment(configuredAdvisor, defaultInstalled, root), clean);
    assert.equal(configuredAdvisor.ADAPTION_API_KEY, 'private');
    assert.equal(scannerEnvironment(clean, defaultInstalled, root), clean);
    assert.deepEqual(scannerEnvironment(clean, missing, root), { ...clean, PLAYWRIGHT_BROWSERS_PATH: root });
    assert.equal(scannerEnvironment(clean, missing, missing), clean);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('target policy accepts loopback HTTP only', () => {
  assert.equal(validateTarget('http://127.0.0.1:5173/'), 'http://127.0.0.1:5173/');
  for (const value of ['https://example.com', 'http://example.com', 'file:///etc/passwd', 'http://user:pass@localhost/', 'http://localhost/#x']) {
    assert.throws(() => validateTarget(value));
  }
});

test('bridge validates launches and only serves verified run artifacts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'outoforder-bridge-'));
  const cliPath = join(root, 'cli.js');
  await writeFile(cliPath, '');
  let child;
  let launch;
  const bridge = createBridge({ port: 0, outputRoot: root, cliPath, spawnScan: (executable, args, options) => {
    launch = { executable, args, options };
    child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => child.emit('close', null);
    return child;
  } });
  await bridge.listen();
  const base = `http://127.0.0.1:${bridge.server.address().port}`;
  const post = (body, origin = base) => fetch(`${base}/api/scans`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ target: 'http://127.0.0.1:5173/', authorized: false })).status, 400);
    assert.equal((await post({ target: 'http://example.com/', authorized: true })).status, 400);
    assert.equal((await post({ target: 'http://127.0.0.1:5173/', authorized: true }, 'http://evil.example')).status, 403);
    const started = await post({ target: 'http://127.0.0.1:5173/', authorized: true });
    assert.equal(started.status, 202);
    const { id } = await started.json();
    assert.deepEqual(launch.args.slice(1, 4), ['scan', 'http://127.0.0.1:5173/', '--detect']);
    assert.equal(launch.options.shell, false);
    assert.equal((await post({ target: 'http://127.0.0.1:5173/', authorized: true })).status, 409);
    assert.equal((await fetch(`${base}/api/scans/${id}/artifacts/..%2fsecret.png`)).status, 409);
    child.emit('close', 1);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal((await (await fetch(`${base}/api/scans/${id}`)).json()).state, 'failed');
    const missing = await post({ target: 'http://127.0.0.1:5173/', authorized: true });
    const missingId = (await missing.json()).id;
    child.emit('close', 0);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal((await (await fetch(`${base}/api/scans/${missingId}`)).json()).state, 'failed');
    const next = await post({ target: 'http://127.0.0.1:5173/', authorized: true });
    const goodId = (await next.json()).id;
    const directory = join(root, `c4-${goodId}`);
    await mkdir(join(directory, 'screenshots'));
    const reference = `runs/c4-${goodId}/screenshots/evidence.png`;
    const finding = { screenshots: { baseline: reference } };
    await writeFile(join(directory, 'detection-report.json'), JSON.stringify({ findings: [finding] }));
    await writeFile(join(directory, 'scope.json'), JSON.stringify({ target: 'http://127.0.0.1:5173/' }));
    await writeFile(join(directory, 'explore.json'), '{}');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/dZkAAAAASUVORK5CYII=', 'base64');
    await writeFile(join(directory, 'screenshots', 'evidence.png'), png);
    await writeFile(join(directory, 'screenshots', 'unlisted.png'), png);
    child.emit('close', 0);
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await (await fetch(`${base}/api/scans/${goodId}`)).json()).state !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal((await (await fetch(`${base}/api/scans/${goodId}`)).json()).state, 'completed');
    assert.equal((await fetch(`${base}/api/scans/${goodId}/report`)).status, 200);
    assert.equal((await fetch(`${base}/api/scans/${goodId}/artifacts/evidence.png`)).status, 200);
    assert.equal((await fetch(`${base}/api/scans/${goodId}/artifacts/unlisted.png`)).status, 404);
    assert.equal((await fetch(`${base}/api/scans/${goodId}/artifacts/%2e%2e%2fsecret.png`)).status, 404);
    const external = join(root, 'external.png');
    await writeFile(external, png);
    await rm(join(directory, 'screenshots', 'evidence.png'));
    try {
      await symlink(external, join(directory, 'screenshots', 'evidence.png'));
      assert.notEqual((await fetch(`${base}/api/scans/${goodId}/artifacts/evidence.png`)).status, 200);
    } catch (error) {
      if (error.code !== 'EPERM') throw error;
    }
  } finally {
    child?.emit('close', 1);
    await bridge.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('trusted presets require manifest, explicit disposable authorization and opt-in reset', async () => {
  const demo = await startDemo({ port: 0, enableReset: true });
  const readOnly = await startDemo({ port: 0 });
  try {
    assert.deepEqual(await presetArgs(demo.origin + '/shop', 'standard', false), []);
    const assisted = await presetArgs(demo.origin + '/', 'demo-assisted', false);
    assert.ok(assisted.includes('--bindings'));
    assert.ok(!assisted.includes('--allow-mutations'));
    await assert.rejects(presetArgs(demo.origin + '/checkout', 'demo-disposable', false), /explicit authorization/);
    await assert.rejects(presetArgs(demo.origin + '/shop', 'demo-disposable', true), /checkout/);
    await assert.rejects(presetArgs(readOnly.origin + '/checkout', 'demo-disposable', true), /DEMO_RESET/);
    const mutation = await presetArgs(demo.origin + '/checkout', 'demo-disposable', true);
    assert.ok(mutation.includes('--allow-mutations'));
    assert.ok(mutation.includes('--disposable-backend'));
    assert.equal(mutation[mutation.indexOf('--reset-url') + 1], demo.origin + '/__reset');
    await assert.rejects(presetArgs(demo.origin + '/shop', 'unknown', false), /Unknown scan preset/);
  } finally { await demo.close(); await readOnly.close(); }
});

test('bridge rejects arbitrary options and serializes simultaneous submissions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'outoforder-bridge-race-'));
  const cliPath = join(root, 'cli.js');
  await writeFile(cliPath, '');
  let child, launches = 0;
  const bridge = createBridge({ port: 0, outputRoot: root, cliPath, spawnScan: () => {
    launches++;
    child = new EventEmitter();
    child.kill = () => child.emit('close', null);
    return child;
  } });
  await bridge.listen();
  const base = 'http://127.0.0.1:' + bridge.server.address().port;
  const post = body => fetch(base + '/api/scans', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const standard = { target: 'http://127.0.0.1:5173/', authorized: true };
  try {
    for (const extra of [{ bindings: '/etc/passwd' }, { resetUrl: 'http://example.com/reset' }, { args: ['--allow-mutations'] }]) {
      assert.equal((await post({ ...standard, ...extra })).status, 400);
    }
    const results = await Promise.all([post(standard), post(standard)]);
    assert.deepEqual(results.map(r => r.status).sort(), [202, 409]);
    assert.equal(launches, 1);
  } finally { child?.emit('close', 1); await bridge.close(); await rm(root, { recursive: true, force: true }); }
});

test('a scanner that fails to spawn releases the single-scan slot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'outoforder-bridge-'));
  const cliPath = join(root, 'cli.js');
  await writeFile(cliPath, '');
  let child;
  const bridge = createBridge({ port: 0, outputRoot: root, cliPath, spawnScan: () => {
    child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => child.emit('close', null);
    return child;
  } });
  await bridge.listen();
  const base = `http://127.0.0.1:${bridge.server.address().port}`;
  const post = () => fetch(`${base}/api/scans`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ target: 'http://127.0.0.1:5173/', authorized: true }) });
  try {
    const { id } = await (await post()).json();
    child.emit('error', new Error('spawn ENOENT'));
    const job = await (await fetch(`${base}/api/scans/${id}`)).json();
    assert.equal(job.state, 'failed');
    assert.match(job.error, /could not start/i);
    assert.equal((await post()).status, 202);
  } finally { await bridge.close(); }
});

test('guided presets use fixed workflows and keep local targeting restrictions', () => {
  const baseline = guidedArgs('http://127.0.0.1:5173/orders', 'orders-baseline', true);
  assert.deepEqual(baseline.slice(0, 2), ['guided', 'http://127.0.0.1:5173/orders']);
  assert.ok(baseline.includes('--authorized-local-qa'));
  assert.ok(!baseline.includes('--evaluate'));
  assert.match(baseline[baseline.indexOf('--workflow') + 1], /samples[\\/]guided-orders\.json$/);
  assert.ok(guidedArgs('http://127.0.0.1:5173/orders', 'orders-recovery', true).includes('--evaluate'));
  assert.throws(() => guidedArgs('http://127.0.0.1:5173/orders', 'orders-baseline', false), /authorized/i);
  assert.throws(() => guidedArgs('http://localhost:5173/orders', 'orders-baseline', true), /127\.0\.0\.1/);
  assert.throws(() => guidedArgs('http://127.0.0.1:5173/shop', 'orders-baseline', true), /expects \/orders/);
  assert.throws(() => guidedArgs('http://127.0.0.1:5173/orders', 'custom-workflow', true), /supported guided workflow preset/);
  assert.deepEqual(guidedArgs('http://127.0.0.1:5173/anywhere', 'accessibility', true), ['a11y', 'http://127.0.0.1:5173/anywhere', '--authorized-local-qa']);
  assert.throws(() => guidedArgs('http://localhost:5173/', 'accessibility', true), /127\.0\.0\.1/);
  assert.throws(() => guidedArgs('http://127.0.0.1:5173/', 'accessibility', false), /authorized/i);
});

test('guided bridge launches only fixed presets and serves its verified report', async () => {
  const root = await mkdtemp(join(tmpdir(), 'outoforder-guided-bridge-'));
  const cliPath = join(root, 'cli.js');
  await writeFile(cliPath, '');
  let child;
  let launch;
  const bridge = createBridge({ port: 0, outputRoot: root, cliPath, spawnScan: (executable, args, options) => {
    launch = { executable, args, options };
    child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => child.emit('close', null);
    return child;
  } });
  await bridge.listen();
  const base = `http://127.0.0.1:${bridge.server.address().port}`;
  const post = body => fetch(`${base}/api/guided-runs`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ target: 'http://127.0.0.1:5173/orders', authorized: false, preset: 'orders-baseline' })).status, 400);
    assert.equal((await post({ target: 'http://example.com/orders', authorized: true, preset: 'orders-baseline' })).status, 400);
    assert.equal((await post({ target: 'http://127.0.0.1:5173/orders', authorized: true, preset: 'orders-baseline', workflow: '/tmp/custom.json' })).status, 400);
    assert.equal((await post({ target: 'http://127.0.0.1:5173/shop', authorized: true, preset: 'orders-baseline' })).status, 400);
    assert.equal((await post({ target: 'http://127.0.0.1:5173/orders', authorized: true, preset: 'not-supported' })).status, 400);
    const started = await post({ target: 'http://127.0.0.1:5173/orders', authorized: true, preset: 'orders-recovery' });
    assert.equal(started.status, 202);
    const { id } = await started.json();
    assert.equal(launch.args[0], cliPath);
    assert.deepEqual(launch.args.slice(1, 3), ['guided', 'http://127.0.0.1:5173/orders']);
    assert.ok(launch.args.includes('--authorized-local-qa'));
    assert.ok(launch.args.includes('--evaluate'));
    assert.match(launch.args[launch.args.indexOf('--workflow') + 1], /samples[\\/]guided-orders\.json$/);
    assert.equal(launch.options.shell, false);
    assert.equal((await post({ target: 'http://127.0.0.1:5173/orders', authorized: true, preset: 'orders-baseline' })).status, 409);

    const directory = join(root, 'guided-123456');
    await mkdir(join(directory, 'screenshots'), { recursive: true });
    const reference = 'runs/guided-123456/screenshots/guided.png';
    await writeFile(join(directory, 'detection-report.json'), JSON.stringify({ findings: [], workflow: {
      source: 'developer-supplied', checks: [{ screenshot: reference }],
    } }));
    await writeFile(join(directory, 'scope.json'), JSON.stringify({ target: 'http://127.0.0.1:5173/orders' }));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/dZkAAAAASUVORK5CYII=', 'base64');
    await writeFile(join(directory, 'screenshots', 'guided.png'), png);
    await writeFile(join(directory, 'screenshots', 'unlisted.png'), png);
    child.stdout.emit('data', `${directory} { source: 'developer-supplied' }\n`);
    child.emit('close', 2);
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await (await fetch(`${base}/api/guided-runs/${id}`)).json()).state !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const job = await (await fetch(`${base}/api/guided-runs/${id}`)).json();
    assert.equal(job.state, 'completed');
    assert.equal(job.preset, 'orders-recovery');
    const report = await (await fetch(`${base}/api/guided-runs/${id}/report`)).json();
    assert.deepEqual(report.files.map(file => file.name), ['detection-report.json', 'scope.json']);
    assert.equal((await fetch(`${base}/api/guided-runs/${id}/artifacts/guided.png`)).status, 200);
    assert.equal((await fetch(`${base}/api/guided-runs/${id}/artifacts/unlisted.png`)).status, 404);
    assert.equal((await fetch(`${base}/api/scans/${id}`)).status, 404);
  } finally {
    child?.emit('close', 1);
    await bridge.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('only confirmed single read-only checks become declarations', () => {
  const target = 'http://127.0.0.1:1234/catalog';
  const review = {action:'input',id:'q',input:'Blue',expected:'Sky',form:true,confirmed:true,evaluate:true,path:'/search'};
  assert.deepEqual(reviewedPlan(target,review),{
    reviewed:true,steps:[{action:'input',id:'q',value:'Blue'}],expect:{path:'/search',text:'Sky'},readOnlySearchForm:true,
  });
  for (const change of [{confirmed:false},{id:'q,button'},{action:'submit'},{input:''},{path:undefined},
    {path:'//other'},{expected:'" >> css=*'},{storageState:'x'},{steps:[]},{selector:'#other'},{evaluate:1}])
    assert.throws(()=>reviewedPlan(target,{...review,...change}));
  for (const url of ['https://example.com',target+'?q=1',target+'#hash'])
    assert.throws(()=>reviewedPlan(url,review));
});

test('operator storage state reaches scans and guided runs but never comes from a request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'outoforder-session-'));
  const cliPath = join(root, 'cli.js');
  const state = join(root, 'state.json');
  await writeFile(cliPath, '');
  await writeFile(state, '{}');
  assert.throws(() => createBridge({ port: 0, outputRoot: root, cliPath, storageState: join(root, 'missing.json') }), /not found/);
  const launches = [];
  const bridge = createBridge({ port: 0, outputRoot: root, cliPath, storageState: state, spawnScan: (executable, args) => {
    launches.push(args);
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter(); child.stdin.end = () => {};
    child.kill = () => child.emit('close', null);
    setTimeout(() => child.emit('close', 1), 5);
    return child;
  } });
  await bridge.listen();
  const base = `http://127.0.0.1:${bridge.server.address().port}`;
  const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/api/scans', { target: 'http://127.0.0.1:5173/', authorized: true, storageState: '/etc/passwd' })).status, 400);
    assert.equal((await post('/api/scans', { target: 'http://127.0.0.1:5173/', authorized: true })).status, 202);
    await new Promise(r => setTimeout(r, 30));
    assert.equal((await post('/api/guided-runs', { target: 'http://127.0.0.1:5173/', authorized: true, preset: 'accessibility' })).status, 202);
    for (const args of launches) assert.deepEqual(args.slice(-2), ['--storage-state', resolve(state)]);
    assert.equal(launches.length, 2);
  } finally { await bridge.close(); await rm(root, { recursive: true, force: true }); }
});
