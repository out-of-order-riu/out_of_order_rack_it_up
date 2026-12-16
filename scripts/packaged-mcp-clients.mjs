import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fixedRun } from '../tests/v2/fixtures.ts';
import { runJob, seeded, seededCase, SECRETS, unlock } from '../tests/v2/read-fixture.ts';

const HARNESS_VERSION = '1.0.0';
const exec = promisify(execFile);

async function withPeer(command, args, { dir, env, protocol }, check) {
  const label = { mcp: 'Independent MCP client', codex: 'Codex app-server', acp: 'Antigravity ACP' }[protocol];
  const jsonrpc = protocol !== 'codex';
  const child = spawn(command, args, { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = once(child, 'close').catch(error => [error.code, null]);
  const pending = new Map();
  let nextId = 0;
  let invalidFrame = false;
  let unexpectedReply = false;
  let privateOutput = false;
  let stderrTail = '';
  child.stdin.on('error', () => {});
  child.stderr.setEncoding('utf8').on('data', chunk => {
    const text = stderrTail + chunk;
    privateOutput ||= SECRETS.some(secret => text.includes(secret));
    stderrTail = text.slice(-512);
  });
  createInterface({ input: child.stdout }).on('line', line => {
    privateOutput ||= SECRETS.some(secret => line.includes(secret));
    try {
      const frame = JSON.parse(line);
      assert(frame && typeof frame === 'object' && !Array.isArray(frame));
      if (jsonrpc) assert.equal(frame.jsonrpc, '2.0');
      if (frame.id === undefined) return;
      if (protocol === 'acp' && frame.method) {
        send({ id: frame.id, error: { code: -32601, message: 'Client method unavailable' } });
        return;
      }
      const reply = pending.get(frame.id);
      if (reply) reply(frame);
      else unexpectedReply = true;
    } catch {
      invalidFrame = true;
    }
  });
  const send = frame => child.stdin.write(JSON.stringify(jsonrpc ? { jsonrpc: '2.0', ...frame } : frame) + '\n');
  const replyTo = async (method, params, timeout = 20_000) => {
    const id = ++nextId;
    const reply = new Promise(resolve => pending.set(id, resolve));
    try {
      send({ id, method, params });
      const response = await Promise.race([
        reply,
        closed.then(([code]) => { throw new Error(`${label} exited (${code}) during ${method}`); }),
        delay(timeout, null, { ref: false }),
      ]);
      assert(response, `${label} timed out during ${method}`);
      return response;
    } finally {
      pending.delete(id);
    }
  };
  try {
    await check({
      replyTo,
      async request(method, params, timeout) {
        const reply = await replyTo(method, params, timeout);
        assert(Object.hasOwn(reply, 'result'), `${label} rejected ${method} (RPC code ${reply.error?.code})`);
        return reply.result;
      },
      notify(method, params) { send({ method, params }); },
      startRead(params) {
        const id = ++nextId;
        send({ id, method: 'tools/call', params });
        return id;
      },
    });
    child.stdin.end();
    const exit = await Promise.race([closed, delay(protocol === 'mcp' ? 10_000 : 30_000, null, { ref: false })]);
    if (protocol !== 'codex' || exit) assert.deepEqual(exit, [0, null], `${label} did not exit cleanly on EOF`);
    assert(!invalidFrame, `${label} emitted invalid protocol output`);
    assert(!unexpectedReply, `${label} returned an unexpected reply, including a possible cancelled read reply`);
    assert(!privateOutput, `${label} disclosed seeded private evidence`);
    return exit !== null;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}

function checkInventory(tools, expected) {
  assert.deepEqual(tools.map(tool => tool.name).sort(), expected);
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
}

async function checkReads(call, fixture, structured) {
  const { project, confirmed, fixed, jobId } = fixture;
  const before = confirmed.job.id;
  const after = fixed.job.id;
  const attemptId = confirmed.attempts[4].attemptId;
  const read = async (name, args = {}) => {
    const result = await call(name, args);
    assert.equal(result.isError ?? false, false, name);
    assert.equal(result.content[0]?.type, 'text', name);
    const data = JSON.parse(result.content[0].text);
    if (structured === false) assert.equal(result.structuredContent, undefined, name);
    else assert.deepEqual(result.structuredContent, data, name);
    return data;
  };

  const doctor = await read('project_doctor');
  assert.equal(doctor.project, project);
  assert.equal(doctor.manifestValid, true);
  assert.equal(doctor.chromium, 'unchecked');
  assert.equal((await read('workflow_list')).project, project);
  assert.equal((await read('workflow_validate')).valid, true);
  const { jobs } = await read('run_list');
  assert.deepEqual(new Set(jobs.map(job => job.jobId)), new Set([before, after, jobId]));
  assert.equal((await read('coverage_get', { jobId: before })).state, 'completed');
  assert.equal((await read('coverage_get', { jobId })).state, 'control');
  const findings = await read('findings_list', { jobId: before });
  assert.deepEqual(findings.confirmed.map(row => row.caseId), [seededCase.id]);
  await read('finding_get', { jobId: before, caseId: seededCase.id });
  const evidence = await read('evidence_get', { jobId: before, attemptId });
  assert.equal(evidence.attemptId, attemptId);
  assert.equal(evidence.valid, true);
  assert.equal(evidence.role, 'treatment');
  const comparison = await read('runs_compare', { before, after });
  assert.deepEqual(comparison.comparisons.map(row => row.status), ['absent']);
  const denied = await call('coverage_get', { jobId: before, path: 'not-a-tool-argument' });
  assert.equal(denied.isError, true);
  assert.equal(JSON.parse(denied.content[0].text).code, 'invalid-input');
}

async function checkGeneric(launch, fixture) {
  for (const protocolVersion of ['2025-11-25', '2024-11-05']) {
    await withPeer(launch.command, launch.args, { ...launch, protocol: 'mcp' }, async peer => {
      const hello = await peer.request('initialize', {
        protocolVersion, capabilities: {}, clientInfo: { name: 'outoforder-packaged-client', version: HARNESS_VERSION },
      });
      assert.equal(hello.protocolVersion, protocolVersion);
      assert.deepEqual(hello.serverInfo, { name: 'outoforder', version: launch.version });
      peer.notify('notifications/initialized');
      checkInventory((await peer.request('tools/list')).tools, launch.toolNames);
      await peer.request('ping');
      const call = (name, args) => peer.request('tools/call', { name, arguments: args });
      await checkReads(call, fixture, protocolVersion !== '2024-11-05');
      const denied = await peer.replyTo('tools/call', { name: 'run_start', arguments: {} });
      assert.equal(denied.error?.code, -32602);
      if (protocolVersion === '2025-11-25') await fixture.cancelRead(peer);
    });
    console.log('Independent MCP harness %s passed with protocol %s', HARNESS_VERSION, protocolVersion);
  }
}

async function checkCodex(command, launch, fixture) {
  assert(isAbsolute(command), 'Supply the absolute Codex executable path after --codex');
  const version = execFileSync(command, ['--version'], { encoding: 'utf8', timeout: 10_000 }).trim();
  const codexDir = join(launch.dir, 'codex settings');
  await mkdir(codexDir);
  const config = [
    '[mcp_servers.outoforder]',
    'command = ' + JSON.stringify(launch.command),
    'args = ' + JSON.stringify(launch.args),
    'required = true',
    '[mcp_servers.outoforder.env]',
    'OUTOFORDER_HOME = ' + JSON.stringify(launch.home),
    '',
  ].join('\n');
  await writeFile(join(codexDir, 'config.toml'), config);
  let cleanExits = 0;
  for (let connection = 0; connection < 2; connection++) {
    const closed = await withPeer(command, ['app-server', '--stdio'], {
      ...launch, protocol: 'codex', env: { ...launch.env, CODEX_HOME: codexDir },
    }, async peer => {
      await peer.request('initialize', { clientInfo: { name: 'outoforder-client-check', version: HARNESS_VERSION } });
      peer.notify('initialized');
      const { thread } = await peer.request('thread/start', { cwd: launch.dir, ephemeral: true, approvalPolicy: 'never' });
      const params = { threadId: thread.id, serverName: 'outoforder' };
      const { data } = await peer.request('mcpServerStatus/list', params);
      const status = data.find(server => server.name === 'outoforder');
      assert(status, 'Codex did not report the configured OutOfOrder server');
      checkInventory(Object.values(status.tools), launch.toolNames);
      const toolParams = (tool, args = {}) => ({ threadId: thread.id, server: 'outoforder', tool, arguments: args });
      await checkReads((name, args) => peer.request('mcpServer/tool/call', toolParams(name, args)), fixture, true);
      const denied = await peer.replyTo('mcpServer/tool/call', toolParams('run_start'));
      assert(denied.error || denied.result?.isError === true, 'Codex accepted run_start');
      const { status: unsubscribed } = await peer.request('thread/unsubscribe', { threadId: thread.id });
      assert.equal(unsubscribed, 'unsubscribed');
      console.log('%s connection %s passed discovery, calls and denial', version, connection + 1);
    });
    if (closed) cleanExits++;
    else console.error('%s connection %s required termination after the EOF deadline', version, connection + 1);
  }
  console.log('%s reconnected through a new app-server process', version);
  assert.equal(cleanExits, 2, 'Codex app-server did not exit cleanly on EOF');
}

function stdioConfig(launch) {
  return { command: launch.command, args: launch.args, env: { OUTOFORDER_HOME: launch.home } };
}

async function checkClaude(command, launch) {
  assert(isAbsolute(command), 'Supply the absolute Claude Code executable path after --claude');
  const configDir = join(launch.dir, 'claude settings');
  await mkdir(configDir);
  const cwd = launch.dir;
  const env = { ...launch.env, CLAUDE_CONFIG_DIR: configDir, DISABLE_AUTOUPDATER: '1' };
  const run = async args => {
    try { return await exec(command, args, { cwd, env, timeout: 30_000 }); }
    catch (error) {
      throw new Error(`Claude Code ${args.slice(0, 2).join(' ')} failed (${error.code ?? error.signal ?? 'unknown error'})`);
    }
  };
  const { stdout: version } = await run(['--version']);
  const server = { type: 'stdio', ...stdioConfig(launch) };
  await run(['mcp', 'add-json', '--scope', 'local', 'outoforder', JSON.stringify(server)]);
  for (let connection = 0; connection < 2; connection++) {
    const { stdout } = await run(['mcp', 'list']);
    assert.match(stdout, /^outoforder:.*Connected/m, 'Claude Code did not connect to the installed server');
  }
  console.log('%s connected twice through mcp list', version.trim());
}

async function checkAntigravity(command, launch, fixture) {
  assert(isAbsolute(command), 'Supply the absolute Antigravity CLI executable path after --agy');
  assert.equal(process.platform, 'win32', 'The isolated Antigravity CLI check uses a temporary Windows user profile');
  const profile = join(launch.dir, 'antigravity profile');
  const configDir = join(profile, '.gemini', 'config');
  const settingsDir = join(profile, '.gemini', 'antigravity-cli');
  await Promise.all([mkdir(configDir, { recursive: true }), mkdir(settingsDir, { recursive: true })]);
  const tools = Object.fromEntries(launch.toolNames.map(name => [name, { eager: true }]));
  const config = { mcpServers: { outoforder: { ...stdioConfig(launch), tools } } };
  await writeFile(join(configDir, 'mcp_config.json'), JSON.stringify(config));
  const settings = join(settingsDir, 'settings.json');
  await writeFile(settings, JSON.stringify({
    permissions: { allow: launch.toolNames.map(name => `mcp(outoforder/${name})`) },
  }));
  const cwd = launch.dir;
  const env = { ...launch.env, USERPROFILE: profile };
  const { stdout: version } = await exec(command, ['--version'], { cwd, env, timeout: 10_000 });
  const { stdout } = await exec(command, ['mcp', 'list'], { cwd, env, timeout: 30_000 });
  assert.match(stdout, /\boutoforder\b/i, 'Antigravity CLI did not list the temporary configuration');
  console.log('Antigravity CLI %s listed the disposable profile configuration', version.trim());

  const before = fixture.confirmed.job.id;
  const after = fixture.fixed.job.id;
  const attemptId = fixture.confirmed.attempts[4].attemptId;
  const expected = {
    project_doctor: fixture.project,
    run_list: before,
    coverage_get: before,
    evidence_get: attemptId,
    runs_compare: 'absent',
  };
  const prefix = 'mcp_outoforder_';
  const prompt = [
    'This is a compatibility check with synthetic fixture data. Use only the named OutOfOrder MCP tools.',
    'Call mcp_outoforder_project_doctor and mcp_outoforder_run_list with empty arguments.',
    `Call mcp_outoforder_coverage_get with jobId ${before}.`,
    `Call mcp_outoforder_evidence_get with jobId ${before} and attemptId ${attemptId}.`,
    `Call mcp_outoforder_runs_compare with before ${before} and after ${after}.`,
    'Report the tool results briefly. Do not use shell, file, browser or other tools.',
  ].join(' ');
  const headless = async prompt => {
    let output;
    try {
      ({ stdout: output } = await exec(command, [
        '-p', prompt, '--settings', settings, '--output-format', 'stream-json', '--print-timeout', '75s',
      ], { cwd, env, timeout: 85_000 }));
    } catch (error) {
      throw new Error(`Antigravity headless run failed (${error.code ?? error.signal ?? 'unknown error'})`);
    }
    assert(!SECRETS.some(secret => output.includes(secret)), 'Antigravity disclosed seeded private evidence');
    return output.trim().split(/\r?\n/).map(line => JSON.parse(line));
  };
  const completedTools = events => events.map(event => event.step_update)
    .filter(step => step?.state === 'DONE' && step.step_type === 'tool');
  for (let connection = 0; connection < 2; connection++) {
    const events = await headless(prompt);
    const available = events.find(event => event.event === 'init')?.init?.tools ?? [];
    const eager = available.filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length));
    const cacheDir = join(profile, '.gemini', 'antigravity-cli', 'mcp', 'outoforder');
    const cache = await readdir(cacheDir).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const schemas = cache.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5));
    assert.deepEqual([...new Set([...eager, ...schemas])].sort(), launch.toolNames,
      'Antigravity did not discover all nine tools');
    const steps = completedTools(events);
    for (const [name, value] of Object.entries(expected)) {
      assert(steps.some(step => step.tool_name === prefix + name && !step.tool_info?.error &&
        JSON.stringify(step.tool_info?.output ?? '').includes(value)), `Antigravity did not return expected ${name} evidence`);
    }
    assert.equal(events.at(-1)?.result?.status, 'SUCCESS', 'Antigravity turn did not complete');
    console.log('Antigravity CLI %s connection %s passed discovery and reads', version.trim(), connection + 1);
  }

  await withPeer(command, ['acp', '--disable-telemetry'], { dir: cwd, env, protocol: 'acp' }, async peer => {
    const hello = await peer.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    assert.equal(hello.protocolVersion, 1);
    const { sessionId } = await peer.request('session/new', { cwd, mcpServers: [] });
    const livePrompt = [
      { type: 'text', text: `Call only mcp_outoforder_coverage_get for jobId ${fixture.jobId}. Use no other tools.` },
    ];
    const readLive = async cancel => {
      let turn;
      await fixture.withPendingRead(async arrived => {
        turn = peer.request('session/prompt', { sessionId, prompt: livePrompt }, 70_000);
        assert.equal(await Promise.race([arrived, turn.then(() => false), delay(60_000, false, { ref: false })]), true,
          'Antigravity did not reach the pending live read');
        if (cancel) {
          peer.notify('session/cancel', { sessionId });
          assert.equal((await turn).stopReason, 'cancelled');
        }
      });
      if (!cancel) assert.equal((await turn).stopReason, 'end_turn');
    };
    await readLive(true);
    await readLive(false);
  });
  console.log('Antigravity CLI %s cancelled a pending live read through ACP', version.trim());

  const missing = 'job-g6-missing001';
  const denied = await headless(`Call only mcp_outoforder_coverage_get with jobId ${missing}. Report the tool error. Use no other tools.`);
  const step = denied.map(event => event.step_update)
    .findLast(entry => entry?.tool_name === prefix + 'coverage_get' && entry.tool_info);
  assert(step, 'Antigravity did not issue the missing-job request');
  const details = JSON.stringify(step.tool_info ?? '');
  const response = denied.at(-1)?.result?.response ?? '';
  assert(/not-found|no such job/i.test(details) || (step.tool_info?.error && /not.found|no such job/i.test(response)),
    'Antigravity did not report the missing-job denial');
  console.log('Antigravity CLI %s reported the missing-job denial', version.trim());
}

export async function checkClients(options, { codex, claude, agy }) {
  const { home, manifest, importInstalled } = options;
  const launch = { ...options, command: process.execPath, args: [options.entry, 'test', 'mcp', '--manifest', manifest] };
  const { versions } = await importInstalled('dist/v2/cli/test.js');
  const { bindProject } = await importInstalled('dist/v2/mcp/project.js');
  const { openLedger } = await importInstalled('dist/v2/ledger/ledger.js');
  const { openEvidenceStore } = await importInstalled('dist/v2/evidence/store.js');
  const { READ_LEASE_PREFIX, startReadEndpoint } = await importInstalled('dist/v2/coordinator/readEndpoint.js');
  const { project, projectScope } = bindProject(manifest, home, versions());
  await mkdir(home, { recursive: true, mode: 0o700 });
  const ledger = openLedger(join(home, 'ledger.sqlite'));
  const store = openEvidenceStore(join(home, 'evidence'));
  const ctx = { ledger, store, project, projectScope };
  let endpoint;
  let heartbeat;
  try {
    const confirmed = await runJob(ctx, seededCase, seeded(), 'g6-confirmed');
    const fixed = await runJob(ctx, seededCase, seeded(fixedRun()), 'g6-fixed', { verifyFix: true });
    const { job } = await runJob(ctx, seededCase, [], 'g6-live', { end: 'queued' });
    const jobId = job.id;
    ledger.transition(jobId, 'preparing');
    ledger.transition(jobId, 'control');
    assert(ledger.acquireLease(project, jobId, 'starting', 300_000).ok);
    const holder = READ_LEASE_PREFIX + 'g6-client-check';
    const listCases = store.listCases.bind(store);
    const withPendingRead = async check => {
      const arrived = Promise.withResolvers();
      const release = Promise.withResolvers();
      store.listCases = async id => {
        if (id === jobId) {
          arrived.resolve(true);
          await release.promise;
        }
        return listCases(id);
      };
      try {
        await check(arrived.promise);
      } finally {
        store.listCases = listCases;
        release.resolve();
      }
      assert.equal(ledger.getJob(jobId).state, 'control');
      assert.equal(ledger.liveLease(project, jobId), holder);
    };
    const cancelRead = async peer => {
      await withPendingRead(async arrived => {
        const requestId = peer.startRead({ name: 'coverage_get', arguments: { jobId } });
        assert(await Promise.race([arrived, delay(5_000, false, { ref: false })]),
          'The cancelled read never reached the live coordinator');
        peer.notify('notifications/cancelled', { requestId, reason: 'compatibility check' });
        await peer.request('ping');
      });
      const live = await peer.request('tools/call', { name: 'coverage_get', arguments: { jobId } });
      assert.equal(live.structuredContent?.state, 'control');
    };
    endpoint = await startReadEndpoint(ctx, jobId, () => ledger.liveLease(project, jobId) === holder);
    assert(ledger.renameLiveLease(project, 'starting', holder));
    heartbeat = setInterval(() => ledger.heartbeat(project, holder, 300_000), 30_000).unref();
    const fixture = { project, confirmed, fixed, jobId, cancelRead, withPendingRead };
    const checks = [() => checkGeneric(launch, fixture)];
    if (claude) checks.push(() => checkClaude(claude, launch));
    if (agy) checks.push(() => checkAntigravity(agy, launch, fixture));
    if (codex) checks.push(() => checkCodex(codex, launch, fixture));
    const failures = [];
    for (const check of checks) {
      try { await check(); }
      catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Packaged MCP client checks failed');
  } finally {
    clearInterval(heartbeat);
    endpoint?.close();
    ledger.close();
    await unlock(home);
  }
}
