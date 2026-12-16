import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createBridge } from '../server/bridge.mjs';

// V2 results need node:sqlite (Node 24+) and a built dist/v2; skip visibly otherwise.
const sqlite = await import('node:sqlite').then(() => true, () => false);

test('V2 results route is read-only, origin-checked and off unless the operator sets a manifest', { skip: !sqlite && 'needs Node 24 (node:sqlite)' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'outoforder-v2-bridge-'));
  const previousHome = process.env.OUTOFORDER_HOME;
  process.env.OUTOFORDER_HOME = join(root, 'home');
  const manifest = join(root, 'outoforder.v2.json');
  const content = { schemaVersion: 1, project: 'demo', target: { origin: 'http://127.0.0.1:19940' }, cases: [{
    id: 'search', test: { file: 'a.spec.ts', title: 'search' }, family: 'read-pair-reorder',
    operations: [{ id: 'a', method: 'GET', path: '/s', query: { q: 'a' } }, { id: 'b', method: 'GET', path: '/s', query: { q: 'b' } }],
    pair: { earlier: 'a', later: 'b' }, assertions: ['latest'],
    fixture: { reset: ['node', '-e', '0'], ready: ['node', '-e', '0'], cleanup: ['node', '-e', '0'] },
    timing: { attemptDeadlineMs: 60000, pendingTimeoutMs: 5000, releaseGapMs: 0 }, budget: { controls: 3, confirmations: 3 },
  }] };
  await writeFile(manifest, JSON.stringify(content));
  const otherRoot = join(root, 'other-checkout');
  await mkdir(otherRoot);
  const otherManifest = join(otherRoot, 'outoforder.v2.json');
  await writeFile(otherManifest, JSON.stringify(content));
  const { openLedger } = await import('../../dist/v2/ledger/ledger.js');
  const { bindProject } = await import('../../dist/v2/mcp/project.js');
  const { versions } = await import('../../dist/v2/cli/test.js');
  const on = createBridge({ port: 0, v2Manifest: manifest });
  const other = createBridge({ port: 0, v2Manifest: otherManifest });
  const off = createBridge({ port: 0, v2Manifest: '' });
  const bad = createBridge({ port: 0, v2Manifest: join(root, 'private-path', 'missing.json') });
  await on.listen();
  await other.listen();
  await off.listen();
  await bad.listen();
  try {
    const ledger = openLedger(join(process.env.OUTOFORDER_HOME, 'ledger.sqlite'));
    let job;
    try {
      const { project, projectScope } = bindProject(manifest, process.env.OUTOFORDER_HOME, versions());
      job = ledger.createJob({ project, projectScope, requestKey: 'key', planDigest: '1'.repeat(64) }).job;
    } finally { ledger.close(); }
    await writeFile(manifest, JSON.stringify({ ...content, project: 'different' }));
    const base = `http://127.0.0.1:${on.server.address().port}`;
    const call = (name, body = {}, origin = base, method = 'POST') => fetch(`${base}/api/v2/tools/${name}`, { method, headers: { origin, 'content-type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });

    const listed = await call('workflow_list');
    assert.equal(listed.status, 200);
    const workflows = (await listed.json()).data;
    assert.equal(workflows.project, 'demo');
    assert.deepEqual(workflows.cases.map(c => c.caseId), ['search']);
    assert.equal((await (await call('run_list', { limit: 5 })).json()).data.jobs[0].jobId, job.id);
    const doctor = await call('project_doctor');
    assert.equal(doctor.status, 200);
    const report = (await doctor.json()).data;
    assert.equal(report.project, 'demo');
    assert.equal(report.chromium, 'unchecked');
    assert.equal(report.cases[0].code, 'TEST_NOT_FOUND');
    assert.equal((await call('project_doctor', { path: 'anything' })).status, 400);

    const otherBase = `http://127.0.0.1:${other.server.address().port}`;
    const otherRequest = (name, body) => fetch(`${otherBase}/api/v2/tools/${name}`, { method: 'POST', headers: { origin: otherBase, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.deepEqual((await (await otherRequest('run_list', {})).json()).data.jobs, []);
    assert.equal((await otherRequest('coverage_get', { jobId: job.id })).status, 404);

    const badBase = `http://127.0.0.1:${bad.server.address().port}`;
    const unavailable = await fetch(`${badBase}/api/v2/tools/project_doctor`, { method: 'POST', headers: { origin: badBase, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(unavailable.status, 503);
    assert.doesNotMatch(await unavailable.text(), /private-path|missing\.json/);

    assert.equal((await call('workflow_list', {}, 'http://evil.example')).status, 403);
    const wrongHost = await new Promise((resolve, reject) => {
      const req = request(`${base}/api/v2/tools/workflow_list`, {
        method: 'POST', headers: { host: 'private-path.example', origin: base, 'content-type': 'application/json' },
      }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end('{}');
    });
    assert.equal(wrongHost, 403);
    assert.equal((await call('workflow_list', {}, base, 'GET')).status, 405);
    assert.equal((await call('run_start')).status, 404);
    assert.equal((await call('coverage_get', { jobId: '../../etc' })).status, 400);

    const offBase = `http://127.0.0.1:${off.server.address().port}`;
    const disabled = await fetch(`${offBase}/api/v2/tools/workflow_list`, { method: 'POST', headers: { origin: offBase, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(disabled.status, 404);
    assert.match((await disabled.json()).error, /OUTOFORDER_V2_MANIFEST/);
  } finally {
    await on.close();
    await other.close();
    await off.close();
    await bad.close();
    if (previousHome === undefined) delete process.env.OUTOFORDER_HOME; else process.env.OUTOFORDER_HOME = previousHome;
    await rm(root, { recursive: true, force: true });
  }
});

test('V2 CLI, dashboard and MCP agree on live and stored evidence and keep private data local', { skip: !sqlite && 'needs Node 24 (node:sqlite)' }, async () => {
  const { tsImport } = await import('tsx/esm/api');
  const { seedReadFixture, seededCase, SECRETS, unlock } = await tsImport('../../tests/v2/read-fixture.ts', import.meta.url);
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { openLedger } = await import('../../dist/v2/ledger/ledger.js');
  const { openEvidenceStore } = await import('../../dist/v2/evidence/store.js');
  const { bindProject } = await import('../../dist/v2/mcp/project.js');
  const { recoverJobs } = await import('../../dist/v2/coordinator/coordinator.js');
  const { readEndpointName } = await import('../../dist/v2/coordinator/readEndpoint.js');
  const { readAddress } = await import('../../dist/v2/coordinator/readWire.js');
  const { versions } = await import('../../dist/v2/cli/test.js');
  const root = await mkdtemp(join(tmpdir(), 'outoforder read parity '));
  const previousHome = process.env.OUTOFORDER_HOME;
  process.env.OUTOFORDER_HOME = root;
  const manifest = join(root, 'outoforder.v2.json');
  const entry = fileURLToPath(new URL('../../dist/engine/cli.js', import.meta.url));
  const bridge = createBridge({ port: 0, v2Manifest: manifest, spawnScan() { assert.fail('read started a scan'); } });
  const ledger = openLedger(join(root, 'ledger.sqlite'), { now: () => 1_765_000_000_000 });
  let diagnostics = '';
  let client;
  let transport;
  async function connectMcp() {
    client = new Client({ name: 'read-parity', version: '1.0.0' });
    transport = new StdioClientTransport({
      command: process.execPath, args: [entry, 'test', 'mcp', '--manifest', manifest],
      env: { OUTOFORDER_HOME: root }, stderr: 'pipe',
    });
    transport.stderr.on('data', data => { diagnostics += data.toString(); });
    await client.connect(transport);
  }
  let child;
  let childExit;
  async function stopChild() {
    if (!child) return;
    child.kill('SIGKILL');
    await childExit;
    child = undefined;
  }
  let listening = false;
  function privateOutput(value) {
    for (const secret of [...SECRETS, root]) {
      const escaped = JSON.stringify(secret).slice(1, -1);
      assert.ok(!value.includes(secret) && !value.includes(escaped), 'a seeded private value appeared in output');
    }
  }

  try {
    await writeFile(manifest, JSON.stringify({
      schemaVersion: 1, project: 'parity', target: { origin: 'http://127.0.0.1:19940' }, cases: [seededCase],
    }));
    const bound = bindProject(manifest, root, versions());
    const fixture = await seedReadFixture({ ...bound, ledger, store: openEvidenceStore(join(root, 'evidence')) });
    const { confirmed, fixed, changed, invalid, pending, interrupted, missing, malformed, legacy, foreign } = fixture;
    const previousJobs = ledger.listJobs(bound.project, { projectScope: bound.projectScope });
    await bridge.listen();
    listening = true;
    await connectMcp();
    const base = `http://127.0.0.1:${bridge.server.address().port}`;
    const call = (name, input) => fetch(`${base}/api/v2/tools/${name}`, {
      method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify(input),
    });
    const runCli = (args, file = manifest) => promisify(execFile)(process.execPath, [
      entry, 'runs', ...args, '--manifest', file,
    ], { env: { ...process.env, OUTOFORDER_HOME: root }, timeout: 15_000 });

    async function agree(name, input, args) {
      const http = await call(name, input);
      assert.equal(http.status, 200);
      const body = await http.text();
      const { stdout, stderr } = await runCli(args);
      const result = await client.callTool({ name, arguments: input });
      privateOutput(body);
      privateOutput(stdout + stderr);
      privateOutput(JSON.stringify(result));
      assert.equal(result.isError, false);
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
      assert.deepEqual(JSON.parse(stdout), JSON.parse(body));
      assert.deepEqual(result.structuredContent, JSON.parse(body).data);
      return result.structuredContent;
    }

    const listing = await agree('run_list', { limit: 2 }, ['list', '--limit', '2']);
    await agree('run_list', { limit: 2, cursor: listing.nextCursor }, ['list', '--limit', '2', '--cursor', JSON.stringify(listing.nextCursor)]);
    const coverage = async run => agree('coverage_get', { jobId: run.job.id }, ['show', run.job.id]);
    const confirmedCoverage = await coverage(confirmed);
    assert.equal(confirmedCoverage.state, 'completed');
    assert.equal(confirmedCoverage.funnel.stages.confirmed, 1);
    assert.equal((await coverage(pending)).cases[0].disposition, 'pending');
    const interruptedCoverage = await coverage(interrupted);
    assert.equal(interruptedCoverage.state, 'interrupted');
    assert.equal(interruptedCoverage.cases[0].code, 'JOB_INTERRUPTED');
    const interruptedAttempt = interrupted.attempts[0].attemptId;
    assert.equal((await agree('evidence_get',
      { jobId: interrupted.job.id, attemptId: interruptedAttempt },
      ['show', interrupted.job.id, '--attempt', interruptedAttempt])).role, 'native');
    assert.equal((await coverage(legacy)).cases[0].disposition, 'unavailable');

    const jobId = confirmed.job.id;
    const caseId = seededCase.id;
    const findings = await agree('findings_list', { jobId }, ['show', jobId, '--findings']);
    assert.equal(findings.confirmed[0].violatedAssertion, 'results-show-latest');
    const report = run => agree('finding_get', { jobId: run.job.id, caseId }, ['show', run.job.id, '--case', caseId]);
    assert.deepEqual((await report(confirmed)).counts['confirm-treatment'], { run: 3, valid: 3, violated: 3 });
    assert.deepEqual((await report(fixed)).counts['confirm-treatment'], { run: 3, valid: 3, violated: 0 });
    assert.ok((await report(invalid)).stop.code);
    const attemptId = confirmed.attempts[4].attemptId;
    const evidence = await agree('evidence_get', { jobId, attemptId }, ['show', jobId, '--attempt', attemptId]);
    assert.equal(evidence.role, 'treatment');
    assert.equal(evidence.valid, true);
    for (const [run, expected] of [[fixed, 'absent'], [changed, 'unevaluable'], [missing, 'unevaluable'], [malformed, 'unevaluable']]) {
      const comparison = await agree('runs_compare', { before: jobId, after: run.job.id }, ['compare', jobId, run.job.id]);
      assert.equal(comparison.comparisons[0].status, expected);
    }
    const malformedId = malformed.attempts.at(-1).attemptId;
    const unavailable = await call('evidence_get', { jobId: malformed.job.id, attemptId: malformedId });
    assert.equal(unavailable.status, 503);
    privateOutput(await unavailable.text());
    await assert.rejects(runCli(['show', malformed.job.id, '--attempt', malformedId]), error => {
      privateOutput(error.stdout + error.stderr);
      return error.code === 1 && JSON.parse(error.stdout).error.code === 'unavailable';
    });
    await assert.rejects(runCli(['list'], join(root, 'private-path', 'missing.json')), error => {
      privateOutput(error.stdout + error.stderr);
      return error.code === 1 && JSON.parse(error.stdout).error.code === 'unavailable';
    });
    const foreignResponse = await call('coverage_get', { jobId: foreign.job.id });
    const missingResponse = await call('coverage_get', { jobId: 'job-99999999' });
    assert.equal(foreignResponse.status, 404);
    assert.equal(await foreignResponse.text(), await missingResponse.text());
    for (const name of ['run_start', 'run_status', 'run_cancel', 'workflow_propose', 'approve', 'reset', 'delete_job']) {
      assert.equal((await call(name, { jobId })).status, 404);
      await assert.rejects(client.callTool({ name, arguments: { jobId } }), { code: -32602 });
    }
    assert.deepEqual(ledger.listJobs(bound.project, { projectScope: bound.projectScope }), previousJobs);

    const liveId = pending.job.id;
    child = fork(fileURLToPath(new URL('../../tests/v2/attach-child.ts', import.meta.url)), [root, liveId], {
      execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let childDiagnostics = '';
    child.stderr.on('data', data => { childDiagnostics += data.toString(); });
    childExit = once(child, 'close');
    const childMessage = () => Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(12_000) }).then(([message]) => message),
      childExit.then(([code]) => {
        const detail = [...SECRETS, root].reduce((value, secret) => value.replaceAll(secret, '[redacted]')
          .replaceAll(JSON.stringify(secret).slice(1, -1), '[redacted]'), childDiagnostics);
        assert.fail(`live fixture exited before the next message (${code})\n${detail}`);
      }),
    ]);
    const ready = await childMessage();
    assert.equal(typeof ready.attemptId, 'string');
    const liveReads = await Promise.all(['coverage_get', 'findings_list'].map(async tool => {
      const response = await call(tool, { jobId: liveId });
      assert.equal(response.status, 200);
      return (await response.json()).ok;
    }));
    assert.deepEqual(liveReads, [true, true]);
    assert.equal((await coverage(pending)).state, 'control');
    const liveEvidence = () => agree('evidence_get', { jobId: liveId, attemptId: ready.attemptId },
      ['show', liveId, '--attempt', ready.attemptId]);
    assert.equal((await liveEvidence()).role, 'native');

    const armed = childMessage();
    child.send('block-next-read');
    assert.equal(await armed, 'armed');
    const reading = childMessage();
    const abort = new AbortController();
    const cancelled = assert.rejects(client.callTool({ name: 'coverage_get', arguments: { jobId: liveId } }, undefined,
      { signal: abort.signal }), /read cancelled/);
    assert.equal(await reading, 'reading');
    abort.abort(new Error('read cancelled'));
    await cancelled;
    await client.close();
    await transport.close();
    await connectMcp();
    assert.equal((await coverage(pending)).state, 'control');
    assert.equal((await coverage(pending)).cases[0].disposition, 'pending');

    await stopChild();
    privateOutput(childDiagnostics);
    const recovery = openLedger(join(root, 'ledger.sqlite'), { now: () => Date.now() + 61_000 });
    try {
      const recovered = await recoverJobs({ ledger: recovery, store: openEvidenceStore(join(root, 'evidence')) });
      assert.equal(recovered.find(v => v.jobId === liveId)?.code, 'JOB_INTERRUPTED');
      assert.equal(recovery.leaseState(bound.project), 'quarantined');
    } finally { recovery.close(); }
    if (process.platform !== 'win32') {
      await assert.rejects(access(readAddress(readEndpointName(bound.projectScope, liveId))), { code: 'ENOENT' });
    }
    const terminal = await coverage(pending);
    assert.equal(terminal.state, 'interrupted');
    assert.equal(terminal.cases[0].code, 'JOB_INTERRUPTED');
    assert.equal((await liveEvidence()).role, 'native');
  } finally {
    await stopChild();
    await client?.close();
    await transport?.close();
    if (listening) await bridge.close();
    ledger.close();
    if (previousHome === undefined) delete process.env.OUTOFORDER_HOME; else process.env.OUTOFORDER_HOME = previousHome;
    await unlock(root);
    await rm(root, { recursive: true, force: true });
  }
  privateOutput(diagnostics);
});
