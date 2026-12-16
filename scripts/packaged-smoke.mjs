import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { release, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const exec = promisify(execFile);
const repo = fileURLToPath(new URL('../', import.meta.url));
const npm = process.env.npm_execpath;
assert(npm, 'Run this check with npm run test:package');
const [mode, ...flags] = process.argv.slice(2);
assert(mode === undefined || mode === '--clients', 'Expected --clients or no arguments');
const { values: clientOptions } = parseArgs({ args: flags, options: {
  codex: { type: 'string' }, claude: { type: 'string' }, agy: { type: 'string' }, tarball: { type: 'string' },
} });
assert(mode || flags.length === 0, 'Client options require npm run test:mcp:clients');
const origin = 'http://127.0.0.1:5174';
const toolNames = [
  'coverage_get', 'evidence_get', 'finding_get', 'findings_list', 'project_doctor', 'run_list',
  'runs_compare', 'workflow_list', 'workflow_validate',
];

async function pack(root) {
  const { stdout } = await exec(process.execPath, [npm, 'pack', '--json', '--pack-destination', root], {
    cwd: repo, timeout: 180_000,
  });
  // npm prints the prepack build output before the JSON manifest.
  const manifestStart = stdout.search(/^\[\s*\{/m);
  assert(manifestStart >= 0, 'npm pack did not print its JSON manifest');
  const [packed] = JSON.parse(stdout.slice(manifestStart));
  const files = new Set(packed.files.map(file => file.path));
  for (const file of [
    'production.mjs', 'dashboard/dist/index.html', 'dashboard/server/v2.mjs',
    'dist/v2/mcp/server.js', 'dist/v2/mcp/stdio.js',
    'dist/v2/coordinator/readEndpoint.js', 'dist/v2/coordinator/readWire.js', 'dist/v2/coordinator/windowsPipe.js',
    'adapters/playwright/package.json',
  ]) assert(files.has(file), 'Missing from tarball: ' + file);
  for (const file of files) assert.doesNotMatch(file, /(^|\/)(node_modules|runs|\.env[^/]*|\.outoforder|traces|sessions)(\/|$)/);
  const tarball = join(root, packed.filename);
  const bytes = await readFile(tarball);
  assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), packed.integrity);
  console.log('Packed %s on %s %s (Node %s), SHA-512 %s',
    packed.id, process.platform, release(), process.versions.node, createHash('sha512').update(bytes).digest('hex'));
  return { tarball, version: packed.version };
}

async function withDashboard(entry, cwd, env, check) {
  const get = (path, options) => fetch(origin + path, {
    ...options, headers: { connection: 'close', ...options?.headers }, signal: AbortSignal.timeout(3_000),
  });
  const refused = error => error.cause?.code === 'ECONNREFUSED';
  await assert.rejects(get('/healthz'), refused);
  const child = spawn(process.execPath, [entry, 'dashboard'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', chunk => { output = (output + chunk).slice(-4096); });
  }
  try {
    for (let i = 0; i < 300 && !output.includes('Dashboard ready at'); i++) {
      assert.equal(child.exitCode, null, output);
      assert.equal(child.signalCode, null, output);
      await Promise.race([closed, delay(100)]);
    }
    assert.match(output, /Dashboard ready at/);
    assert.equal(await (await get('/healthz')).text(), 'ready');
    assert.match(await (await get('/')).text(), /OutOfOrder/);
    await check((name, input = {}) => get('/api/v2/tools/' + name, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(input),
    }));
  } finally {
    child.kill('SIGTERM');
    const stopped = await Promise.race([closed, delay(10_000, null, { ref: false })]);
    if (!stopped) {
      child.kill('SIGKILL');
      await closed;
    }
    assert(stopped, 'Dashboard shutdown timed out');
    if (process.platform !== 'win32' && output.includes('Dashboard ready at')) assert.equal(stopped[0], 0, output);
  }
  await assert.rejects(get('/healthz'), refused);
}

async function checkInstalled(dir, version) {
  const require = createRequire(join(dir, 'package.json'));
  // Windows runners may expose TEMP through an 8.3 alias. Compare physical
  // locations and still require the package to live inside this installation.
  const installed = await realpath(require.resolve('outoforder/package.json'));
  assert.equal(installed, join(await realpath(dir), 'node_modules', 'outoforder', 'package.json'));
  const pkg = require(installed);
  version ??= pkg.version;
  const entry = resolve(dirname(installed), pkg.bin.outoforder);
  const importInstalled = file => import(pathToFileURL(resolve(dirname(installed), file)).href);
  const fromPackage = createRequire(installed);
  const sdk = require(join(dir, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json'));
  assert.equal(sdk.version, pkg.dependencies['@modelcontextprotocol/sdk']);
  for (const dependency of ['tsx', 'vitest', 'vite']) {
    assert.throws(() => fromPackage.resolve(dependency), { code: 'MODULE_NOT_FOUND' });
  }

  const manifest = join(dir, 'outoforder.v2.json');
  await copyFile(join(repo, 'adapters', 'playwright', 'outoforder.v2.json'), manifest);
  const home = join(dir, 'private home');
  const env = { ...process.env, OUTOFORDER_HOME: home, OUTOFORDER_V2_MANIFEST: '', OUTOFORDER_CONTAINER: '0' };
  delete env.NODE_OPTIONS;
  const cli = args => exec(process.execPath, [entry, ...args], { cwd: dir, env, timeout: 30_000 });
  assert.equal((await cli(['--version'])).stdout.trim(), version);
  assert.match((await cli(['--help'])).stdout, /dashboard/);
  if (mode === '--clients') {
    const { checkClients } = await import('./packaged-mcp-clients.mjs');
    await checkClients({ dir, entry, env, home, importInstalled, manifest, toolNames, version }, clientOptions);
    return;
  }
  await withDashboard(entry, dir, env, async call => {
    const response = await call('workflow_list');
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /OUTOFORDER_V2_MANIFEST/);
  });

  const { versions } = await importInstalled('dist/v2/cli/test.js');
  const { bindProject } = await importInstalled('dist/v2/mcp/project.js');
  const { openLedger } = await importInstalled('dist/v2/ledger/ledger.js');
  const { openEvidenceStore } = await importInstalled('dist/v2/evidence/store.js');
  const { READ_LEASE_PREFIX, startReadEndpoint } = await importInstalled('dist/v2/coordinator/readEndpoint.js');
  const adapter = require(join(dirname(installed), 'adapters', 'playwright', 'package.json'));
  assert.deepEqual(versions(), {
    outoforder: version, adapter: adapter.version, adapterRunnerRange: adapter.peerDependencies['@playwright/test'],
  });
  const { project, projectScope, manifest: content } = bindProject(manifest, home, versions());
  await mkdir(home, { recursive: true, mode: 0o700 });
  const ledger = openLedger(join(home, 'ledger.sqlite'));
  let endpoint;
  try {
    const store = openEvidenceStore(join(home, 'evidence'));
    const { job } = ledger.createJob({ project, projectScope, requestKey: 'package-smoke', planDigest: '1'.repeat(64) });
    const jobId = job.id;
    await store.writeCase(jobId, content.cases[0]);
    ledger.transition(jobId, 'preparing');
    ledger.transition(jobId, 'control');
    assert(ledger.acquireLease(project, jobId, 'starting', 180_000).ok);
    const holder = READ_LEASE_PREFIX + 'package-smoke';
    let attachedReads = 0;
    const listCases = store.listCases.bind(store);
    store.listCases = id => { attachedReads++; return listCases(id); };
    endpoint = await startReadEndpoint({ project, projectScope, ledger, store }, jobId,
      () => ledger.liveLease(project, jobId) === holder);
    assert(ledger.renameLiveLease(project, 'starting', holder));

    const live = JSON.parse((await cli(['runs', 'show', jobId, '--manifest', manifest])).stdout);
    assert.equal(live.ok, true);
    assert.equal(live.data.state, 'control');
    assert.deepEqual(live.data.cases.map(c => c.disposition), ['pending']);
    assert.equal(attachedReads, 1);
    await withDashboard(entry, dir, { ...env, OUTOFORDER_V2_MANIFEST: manifest }, async call => {
      const response = await call('coverage_get', { jobId });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), live);
    });
    assert.equal(attachedReads, 2);

    // Each connection opens the installed executable and waits for a clean EOF exit.
    for (let connection = 1; connection <= 2; connection++) {
      const replies = await mcp(cli, manifest, jobId);
      assert.equal(replies.get(1).result.protocolVersion, '2025-06-18');
      assert.equal(replies.get(1).result.serverInfo.name, 'outoforder');
      const tools = replies.get(2).result.tools;
      assert.deepEqual(tools.map(tool => tool.name).sort(), toolNames);
      assert(tools.every(tool => tool.annotations.readOnlyHint));
      const doctor = replies.get(3).result.structuredContent;
      assert.equal(doctor.project, project);
      assert.equal(doctor.manifestValid, true);
      assert.equal(doctor.chromium, 'unchecked');
      const coverage = replies.get(4).result;
      assert.equal(coverage.isError, false);
      assert.deepEqual(coverage.structuredContent, live.data);
      assert.deepEqual(JSON.parse(coverage.content[0].text), live.data);
      assert.equal(attachedReads, 2 + connection);
    }
    endpoint.close();
    endpoint = undefined;
    ledger.releaseLease(project, holder, 'failed');
    ledger.transition(jobId, 'interrupted');
    const stored = JSON.parse((await cli(['runs', 'show', jobId, '--manifest', manifest])).stdout);
    assert.equal(stored.ok, true);
    assert.equal(stored.data.state, 'interrupted');
    assert.equal(attachedReads, 4);
  } finally {
    endpoint?.close();
    ledger.close();
  }
}

async function mcp(cli, manifest, jobId) {
  const pending = cli(['test', 'mcp', '--manifest', manifest]);
  const { stdin, stdout } = pending.child;
  const lines = createInterface({ input: stdout });
  const frame = message => JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n';
  const initialized = Promise.race([
    once(lines, 'line').then(([line]) => JSON.parse(line)),
    pending.then(() => assert.fail('MCP exited before initialization')),
  ]);
  stdin.write(frame({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: { name: 'installed-package-smoke', version: '1' } } }));
  try {
    const reply = await initialized;
    assert.equal(reply.id, 1);
    assert.equal(reply.result?.serverInfo?.name, 'outoforder');
  } catch (error) {
    pending.child.kill();
    await pending.catch(() => {});
    throw error;
  }
  const messages = [
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'project_doctor', arguments: {} } },
    { id: 4, method: 'tools/call', params: { name: 'coverage_get', arguments: { jobId } } },
  ];
  stdin.end(messages.map(frame).join(''));
  const output = (await pending).stdout;
  const replies = output.trim().split('\n').map(line => JSON.parse(line));
  assert(replies.every(reply => reply.jsonrpc === '2.0'));
  assert.deepEqual(replies.map(reply => reply.id).sort(), [1, 2, 3, 4]);
  return new Map(replies.map(reply => [reply.id, reply]));
}

const root = await mkdtemp(join(tmpdir(), 'outoforder package '));
try {
  const { tarball, version } = clientOptions.tarball
    ? { tarball: resolve(clientOptions.tarball) }
    : await pack(root);
  const dir = join(root, 'installed project');
  await mkdir(dir);
  await writeFile(join(dir, 'package.json'), '{"name":"installed-smoke","private":true}\n');
  const archive = join(dir, 'release.tgz');
  await copyFile(tarball, archive);
  if (clientOptions.tarball) {
    console.log('Supplied tarball on %s %s (Node %s), SHA-512 %s',
      process.platform, release(), process.versions.node, createHash('sha512').update(await readFile(archive)).digest('hex'));
  }
  await exec(process.execPath, [
    npm, 'install', '--omit=dev', '--no-audit', '--no-fund', './release.tgz',
  ], { cwd: dir, timeout: 180_000 });
  await checkInstalled(dir, version);
  if (!mode) console.log('Installed CLI, V1/V2 dashboard and MCP reattachment passed');
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
