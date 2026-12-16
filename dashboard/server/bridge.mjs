import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir, realpath, stat, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { analyzeFindings } from './ai.mjs';
import { analyzeCoverage } from './adaption.mjs';
import { openV2 } from './v2.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const engineRoot = resolve(here, '../..');
const runsRoot = resolve(engineRoot, 'runs');
const cli = resolve(engineRoot, 'dist/engine/cli.js');
const demoBindings = resolve(engineRoot, 'demo-app/outoforder.bindings.json');
const idPattern = /^[a-f0-9-]{36}$/;
const pngPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.png$/;
const maxJson = 20 * 1024 * 1024;
const maxPng = 10 * 1024 * 1024;
const guidedWorkflowRoot = resolve(engineRoot, 'samples');
const guidedPresets = Object.freeze({
  'orders-baseline': {
    label: 'Orders baseline',
    workflow: 'guided-orders.json',
    route: '/orders',
    args: [],
  },
  'orders-recovery': {
    label: 'Orders failure recovery',
    workflow: 'guided-orders.json',
    route: '/orders',
    args: ['--evaluate'],
  },
  // Page-load axe-core check: no workflow file, no baseline, any simple path on the local target.
  accessibility: { label: 'Accessibility only', accessibility: true },
});
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function withoutProviderKeys(environment) {
  if ('ADAPTION_API_KEY' in environment || 'GROQ_API_KEY' in environment) {
    environment = { ...environment };
    delete environment.ADAPTION_API_KEY;
    delete environment.GROQ_API_KEY;
  }
  return environment;
}

export function scannerEnvironment(environment = process.env, defaultExecutable = chromium.executablePath(), fallback = join(tmpdir(), 'outoforder-c0-browsers')) {
  environment = withoutProviderKeys(environment);
  if (environment.PLAYWRIGHT_BROWSERS_PATH || existsSync(defaultExecutable) || !existsSync(fallback)) return environment;
  return { ...environment, PLAYWRIGHT_BROWSERS_PATH: fallback };
}

function inside(child, parent) { return child.startsWith(parent + sep); }

function stopChild(child) {
  if (process.platform === 'win32' && Number.isInteger(child.pid)) {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true }).on('error', () => child.kill());
  } else if (Number.isInteger(child.pid)) {
    // The scanner is spawned detached, so its process group also holds Chromium.
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
  } else child.kill();
}

const maxRetainedJobs = 20;

// Dev UI origins; override with OUTOFORDER_DASHBOARD_ORIGINS (comma-separated loopback origins).
function dashboardOrigins(environment = process.env) {
  const configured = (environment.OUTOFORDER_DASHBOARD_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean)
    .filter(value => { try { const url = new URL(value); return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.origin === value; } catch { return false; } });
  return configured.length ? configured : ['http://127.0.0.1:5174', 'http://localhost:5174'];
}

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(body);
}

export function validateTarget(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('Enter a valid local HTTP target.');
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a valid local HTTP target.'); }
  if (url.protocol !== 'http:' || url.username || url.password || url.hash || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Only loopback HTTP targets are enabled for live scans.');
  }
  return url.href;
}

// Manifest declares compatibility, not proof of backend isolation.
export async function presetArgs(target, preset, disposable) {
  if (preset === 'standard') {
    if (disposable) throw new Error('Disposable authorization requires the checkout preset.');
    return [];
  }
  if (!['demo-assisted', 'demo-disposable'].includes(preset)) throw new Error('Unknown scan preset.');
  const url = new URL(validateTarget(target));
  if (url.search || !['/', '/shop', '/orders', '/checkout'].includes(url.pathname)) throw new Error('Choose a supported Paper & Grain demo route.');
  const mutating = preset === 'demo-disposable';
  if (mutating && (disposable !== true || url.pathname !== '/checkout')) throw new Error('Disposable checkout requires explicit authorization and the /checkout route.');
  if (!mutating && disposable) throw new Error('Disposable authorization requires the checkout preset.');
  const response = await fetch(new URL('/__outoforder/manifest', url.origin), {
    redirect: 'error', signal: AbortSignal.timeout(3000), headers: { accept: 'application/json' },
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    await response.body?.cancel();
    throw new Error('Paper & Grain demo manifest is unavailable.');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing demo manifest.');
  let length = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 4096) throw new Error('Demo manifest is too large.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (manifest?.application !== 'paper-and-grain' || manifest.version !== 1 ||
      manifest.origin !== url.origin || !['buggy', 'fixed'].includes(manifest.mode) ||
      typeof manifest.resetEnabled !== 'boolean') throw new Error('Target does not match the supported demo contract.');
  if (mutating && !manifest.resetEnabled) throw new Error('Start a dedicated demo with DEMO_RESET=1 before enabling mutations.');
  const args = ['--max-depth', '0', '--max-actions', '12', '--bindings', demoBindings];
  if (mutating) args.push('--allow-mutations', '--disposable-backend', '--environment', 'isolated-disposable',
    '--reset-url', new URL('/__reset', url.origin).href, '--api-probe', '/api/orders', '--idempotent', '#pay');
  return args;
}

// A reviewed check is a single observed control or a direct view. The engine
// parses the generated declaration again and checks live controls before use.
export function reviewedPlan(target, review) {
  guidedArgs(target, 'accessibility', true); // Same canonical loopback page policy.
  const allowed = ['action','id','input','expected','also','path','form','evaluate','confirmed'];
  const validText = value => typeof value === 'string' && /^[\x20-\x7e]{1,100}$/.test(value) && value.trim() === value;
  const exact = value => validText(value) && !/["\\]/.test(value);
  if (!review || typeof review !== 'object' || Array.isArray(review) ||
      Object.keys(review).some(key=>!allowed.includes(key)) || review.confirmed !== true ||
      !['page','input','click'].includes(review.action) || !exact(review.expected) ||
      (review.also !== undefined && (!exact(review.also) || review.also === review.expected)) ||
      typeof review.evaluate !== 'boolean' || typeof review.form !== 'boolean')
    throw new Error('Review the check and supply distinct exact fixture text (printable ASCII, no quotes or backslashes).');
  const {action,id,input,expected,also,path,form,evaluate} = review;
  if ((action === 'page' ? id !== '' || path !== undefined : typeof id !== 'string' || !/^[A-Za-z][\w-]{0,63}$/.test(id)) ||
      (action === 'input' ? !validText(input) : input !== undefined || form) ||
      (path !== undefined && (typeof path !== 'string' || !/^\/[A-Za-z0-9_-][A-Za-z0-9_/-]{0,127}$/.test(path))) ||
      (evaluate && !path)) throw new Error('Unsupported control, input or GET path. Keep this check manual.');
  return {
    reviewed:true,
    steps:action === 'page' ? [] : [{action,id,...(input ? {value:input} : {})}],
    expect:{...(path ? {path} : {visibleOnly:true}),text:expected,...(also ? {alsoText:also} : {})},
    ...(form ? {readOnlySearchForm:true} : {}),
  };
}
export function guidedArgs(target, preset, authorized) {
  if (authorized !== true) throw new Error('Confirm that you are authorized to run guided QA on this local target.');
  const url = new URL(validateTarget(target));
  if (url.hostname !== '127.0.0.1' || !url.port || url.port === '0' || url.search || url.hash ||
      !/^\/[A-Za-z0-9_/-]*$/.test(url.pathname)) {
    throw new Error('Guided QA requires a canonical 127.0.0.1 URL with a port and a simple path.');
  }
  const definition = guidedPresets[preset];
  if (!definition) throw new Error('Choose a supported guided workflow preset.');
  if (definition.accessibility) return ['a11y', url.href, '--authorized-local-qa'];
  if (url.pathname !== definition.route) throw new Error(`The ${definition.label} preset expects ${definition.route} on the local demo.`);
  return ['guided', url.href, '--authorized-local-qa', '--workflow', resolve(guidedWorkflowRoot, definition.workflow), ...definition.args];
}

function guidedOutputDirectory(stdout, cwd) {
  const match = /^(.+?)\s+\{/m.exec(stdout);
  return match ? resolve(cwd, match[1].trim()) : undefined;
}

async function latestGuidedDirectory(root, since) {
  try {
    const candidates = [];
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^guided-\d+$/.test(entry.name)) continue;
      const path = join(root, entry.name);
      const info = await stat(path);
      if (info.mtimeMs >= since - 2_000) candidates.push({ path, time: info.mtimeMs });
    }
    return candidates.sort((a, b) => a.time - b.time).at(-1)?.path;
  } catch {
    return undefined;
  }
}

function guidedFailureMessage(diagnostics) {
  const lines = diagnostics.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const error = [...lines].reverse().find(line => /^Error:\s+\S/.test(line));
  return (error ?? lines.at(-1) ?? '').slice(0, 500);
}

function screenshotReferences(value) {
  const found = new Set();
  const visit = (entry, depth) => {
    if (depth > 12) return;
    if (typeof entry === 'string') {
      if (/^runs\/[^/]+\/screenshots\/[^/]+\.png$/i.test(entry)) found.add(entry);
      return;
    }
    if (!entry || typeof entry !== 'object') return;
    for (const child of Array.isArray(entry) ? entry : Object.values(entry)) visit(child, depth + 1);
  };
  visit(value, 0);
  return found;
}

async function boundedFile(path, root, max, signature = false) {
  const canonicalRoot = await realpath(root);
  const canonical = await realpath(path);
  if (!inside(canonical, canonicalRoot)) throw new Error('Artifact is outside this scan.');
  const info = await stat(canonical);
  if (!info.isFile() || info.size > max) throw new Error('Artifact is unavailable or too large.');
  const bytes = await readFile(canonical);
  if (signature && !bytes.subarray(0, 8).equals(pngSignature)) throw new Error('Screenshot is not a PNG.');
  return bytes;
}

async function reportFiles(job) {
  if (!inside(await realpath(job.directory), await realpath(job.outputRoot))) throw new Error('Run directory is outside controlled output.');
  const names = ['detection-report.json', 'scope.json', 'explore.json'];
  const files = [];
  for (const name of names) {
    const bytes = await boundedFile(join(job.directory, name), job.directory, maxJson);
    files.push({ name, value: JSON.parse(bytes.toString('utf8')) });
  }
  if (!Array.isArray(files[0].value.findings)) throw new Error('Detection output is incomplete.');
  return files;
}

async function guidedReportFiles(job) {
  if (!job.directory || !inside(await realpath(job.directory), await realpath(job.outputRoot))) throw new Error('Guided run directory is outside controlled output.');
  const names = ['detection-report.json', 'scope.json'];
  const files = [];
  for (const name of names) {
    const bytes = await boundedFile(join(job.directory, name), job.directory, maxJson);
    files.push({ name, value: JSON.parse(bytes.toString('utf8')) });
  }
  if (!Array.isArray(files[0].value.findings)) throw new Error('Guided detection output is incomplete.');
  return files;
}

export function createBridge({ port = 5175, host = '127.0.0.1', frontend, cwd = engineRoot, spawnScan = spawn, timeoutMs = 8 * 60_000, outputRoot = runsRoot, cliPath = cli, storageState = process.env.OUTOFORDER_STORAGE_STATE, v2Manifest = process.env.OUTOFORDER_V2_MANIFEST } = {}) {
  // Operator-chosen private session for authenticated fixtures; never taken from a web request.
  if (storageState && !existsSync(storageState)) throw new Error('OUTOFORDER_STORAGE_STATE file not found.');
  const sessionArgs = storageState ? ['--storage-state', resolve(storageState)] : [];
  const jobs = new Map();
  let active;
  let activeChild;
  let v2;
  let closing = false;
  // Production has already verified Playwright's configured cache at startup.
  const childEnvironment = () => frontend ? withoutProviderKeys(process.env) : scannerEnvironment();
  const server = createServer(async (req, res) => {
    let v2Request = false;
    try {
      const actualPort = server.address().port;
      const hostHeader = req.headers.host;
      const boundHost = host.includes(':') ? `[${host}]` : host;
      const allowedHosts = new Set([`${frontend ? '127.0.0.1' : boundHost}:${actualPort}`, `localhost:${actualPort}`]);
      const allowedOrigins = new Set([`http://${hostHeader}`, ...(frontend ? [] : dashboardOrigins())]);
      if (!allowedHosts.has(hostHeader) || (req.headers.origin && !allowedOrigins.has(req.headers.origin))) return json(res, 403, { error: 'Invalid host or origin.' });
      const url = new URL(req.url, `http://${hostHeader}`);
      const path = url.pathname;
      if (frontend && req.method === 'GET' && !path.startsWith('/api/')) return await frontend(path, res);
      if (req.method === 'POST' && (path === '/api/ai/analyze' || path === '/api/adaption/coverage')) {
        if (!allowedOrigins.has(req.headers.origin) || req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 403, { error: 'Allowed-origin JSON request required.' });
        const chunks = [];
        let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 256 * 1024) return json(res, 413, { error: 'Request is too large.' }); chunks.push(chunk); }
        let input;
        try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'Invalid JSON.' }); }
        try {
          const result = path === '/api/adaption/coverage'
            ? await analyzeCoverage(input)
            : await analyzeFindings(input?.findings);
          return json(res, 200, result);
        }
        catch (error) { return json(res, error.status ?? 500, { error: error.message }); }
      }
      const v2Tool = path.match(/^\/api\/v2\/tools\/([a-z_]{1,40})$/);
      if (v2Tool) {
        v2Request = true;
        // Read-only V2 results (the MCP tool handlers). Nothing here starts, cancels or approves a run.
        const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'].map(name => `${name}:${actualPort}`);
        const peer = req.socket.remoteAddress;
        if (!loopbackHosts.includes(hostHeader) || !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(peer)) {
          return json(res, 403, { error: 'Invalid host or origin.' });
        }
        if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
        if (!allowedOrigins.has(req.headers.origin) || req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 403, { error: 'Allowed-origin JSON request required.' });
        if (!v2Manifest) return json(res, 404, { error: 'V2 results are off. Start the dashboard with OUTOFORDER_V2_MANIFEST set to your outoforder.v2.json.' });
        const chunks = [];
        let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 4096) return json(res, 413, { error: 'Request is too large.' }); chunks.push(chunk); }
        let input;
        try { input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return json(res, 400, { error: 'Invalid JSON.' }); }
        const results = await v2;
        if (!results) return json(res, 503, { error: 'V2 results are unavailable. Check the configured manifest, local data directory, Node version and engine build, then restart.' });
        const result = await results.call(v2Tool[1], input);
        const status = result.ok ? 200 : { 'not-found': 404, unavailable: 503 }[result.error.code] ?? 400;
        return json(res, status, result);
      }
      if (req.method === 'POST' && path === '/api/scans') {
        if (!allowedOrigins.has(req.headers.origin) || req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 403, { error: 'Allowed-origin JSON request required.' });
        if (active) return json(res, 409, { error: 'A scan is already running.' });
        const chunks = [];
        let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 4096) return json(res, 413, { error: 'Request is too large.' }); chunks.push(chunk); }
        let input;
        try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'Invalid JSON.' }); }
        if (!input || typeof input !== 'object' || Array.isArray(input) ||
            Object.keys(input).some(key => !['target', 'authorized', 'preset', 'disposable'].includes(key)) ||
            (input.disposable !== undefined && typeof input.disposable !== 'boolean')) return json(res, 400, { error: 'Invalid scan configuration.' });
        if (input.authorized !== true) return json(res, 400, { error: 'Confirm that you are authorized to scan this target.' });
        let target;
        try { target = validateTarget(input.target); } catch (error) { return json(res, 400, { error: error.message }); }
        // Reserve before asynchronous manifest and filesystem I/O.
        if (active) return json(res, 409, { error: 'A scan is already running.' });
        const id = randomUUID();
        active = id;
        const preset = input.preset ?? 'standard';
        let extraArgs;
        try { extraArgs = await presetArgs(target, preset, input.disposable === true); }
        catch (error) {
          active = undefined;
          return json(res, 400, { error: error.message || 'Invalid demo scan configuration.' });
        }
        const directory = join(outputRoot, `c4-${id}`);
        const job = { id, kind: 'scan', target, preset, directory, outputRoot, state: 'queued', diagnostics: '', startedAt: new Date().toISOString() };
        jobs.set(id, job);
        for (const [oldId, old] of jobs) {
          if (jobs.size <= maxRetainedJobs) break;
          if (old.state !== 'queued' && old.state !== 'running') jobs.delete(oldId);
        }
        try {
          await mkdir(directory, { recursive: true });
          await stat(cliPath);
          const args = [cliPath, 'scan', target, '--detect', '--out', directory, ...extraArgs, ...(preset === 'standard' ? sessionArgs : [])];
          if (closing) throw new Error('Dashboard is stopping.');
          const child = spawnScan(process.execPath, args, { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32', env: childEnvironment() });
          activeChild = child;
          job.state = 'running';
          const append = chunk => { job.diagnostics = (job.diagnostics + chunk.toString('utf8')).slice(-8192); };
          child.stdout?.on('data', append);
          child.stderr?.on('data', append);
          const timer = setTimeout(() => { job.timedOut = true; stopChild(child); }, timeoutMs);
          child.on('error', error => {
            append(error.message);
            // A spawn failure never emits a usable exit; release the slot here.
            if (!Number.isInteger(child.pid) && job.state === 'running') {
              clearTimeout(timer);
              job.state = 'failed';
              job.error = `Scanner could not start: ${error.message}`;
              if (active === id) { active = undefined; activeChild = undefined; }
            }
          });
          child.on('close', async code => {
            clearTimeout(timer);
            if (job.state === 'failed') return;
            try {
              if (code !== 0 || job.timedOut) throw new Error(job.timedOut ? 'Scan timed out.' : `Scanner exited with code ${code}.`);
              await reportFiles(job);
              job.state = 'completed';
            } catch (error) {
              job.state = 'failed';
              job.error = error.message;
            } finally { if (active === id) { active = undefined; activeChild = undefined; } }
          });
        } catch (error) { job.state = 'failed'; job.error = error.message; active = undefined; }
        if (job.state === 'failed') return json(res, 500, { error: job.error || 'Scan could not start.' });
        return json(res, 202, { id, state: job.state });
      }
      if (req.method === 'POST' && path === '/api/guided-runs') {
        if (!allowedOrigins.has(req.headers.origin) || req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 403, { error: 'Allowed-origin JSON request required.' });
        if (active) return json(res, 409, { error: 'A scan or guided run is already running.' });
        const chunks = [];
        let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 4096) return json(res, 413, { error: 'Request is too large.' }); chunks.push(chunk); }
        let input;
        try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'Invalid JSON.' }); }
        if (!input || typeof input !== 'object' || Array.isArray(input) ||
            Object.keys(input).some(key => !['target', 'authorized', 'preset', ...(input.preset === 'reviewed' ? ['review'] : [])].includes(key))) return json(res, 400, { error: 'Invalid guided scan configuration.' });
        if (input.authorized !== true) return json(res, 400, { error: 'Confirm that you are authorized to run guided QA on this local target.' });
        let target;
        let extraArgs;
        let workflowInput;
        try {
          target = validateTarget(input.target);
          if (input.preset === 'reviewed') {
            const plan = reviewedPlan(target, input.review);
            workflowInput = JSON.stringify(plan);
            extraArgs = ['guided',target,'--authorized-local-qa','--workflow','-',...(input.review.evaluate ? ['--evaluate'] : [])];
          } else extraArgs = guidedArgs(target, input.preset, true);
        } catch (error) {
          return json(res, 400, { error: error.message || 'Invalid guided scan configuration.' });
        }
        if (active) return json(res, 409, { error: 'A scan or guided run is already running.' });
        const id = randomUUID();
        active = id;
        const job = { id, kind: 'guided', target, preset: input.preset, directory: undefined, outputRoot, state: 'queued', diagnostics: '', startedAt: new Date().toISOString() };
        jobs.set(id, job);
        for (const [oldId, old] of jobs) {
          if (jobs.size <= maxRetainedJobs) break;
          if (old.state !== 'queued' && old.state !== 'running') jobs.delete(oldId);
        }
        try {
          await stat(cliPath);
          const args = [cliPath, ...extraArgs, ...sessionArgs];
          if (closing) throw new Error('Dashboard is stopping.');
          const child = spawnScan(process.execPath, args, { cwd, shell: false, stdio: [workflowInput ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32', env: childEnvironment() });
          if (workflowInput) {
            child.stdin.on('error', () => { job.inputFailed = true; });
            child.stdin.end(workflowInput);
          }
          activeChild = child;
          job.state = 'running';
          let stdout = '';
          const append = chunk => { job.diagnostics = (job.diagnostics + chunk.toString('utf8')).slice(-8192); };
          child.stdout?.on('data', chunk => { stdout += chunk.toString('utf8'); append(chunk); });
          child.stderr?.on('data', append);
          const timer = setTimeout(() => { job.timedOut = true; stopChild(child); }, timeoutMs);
          child.on('error', error => {
            append(error.message);
            if (!Number.isInteger(child.pid) && job.state === 'running') {
              clearTimeout(timer);
              job.state = 'failed';
              job.error = `Guided QA could not start: ${error.message}`;
              if (active === id) { active = undefined; activeChild = undefined; }
            }
          });
          child.on('close', async code => {
            clearTimeout(timer);
            if (job.state === 'failed') return;
            try {
              if (job.timedOut) throw new Error('Guided QA timed out.');
              if (job.inputFailed) throw new Error('Could not send the reviewed check to the engine.');
              if (code !== 0 && code !== 2) throw new Error(guidedFailureMessage(job.diagnostics) || `Guided QA exited with code ${code}.`);
              const directory = guidedOutputDirectory(stdout, cwd) ?? (workflowInput ? undefined : await latestGuidedDirectory(job.outputRoot, Date.parse(job.startedAt)));
              if (!directory) throw new Error('Guided QA did not report an output directory.');
              job.directory = await realpath(directory);
              await guidedReportFiles(job);
              job.state = 'completed';
            } catch (error) {
              job.state = 'failed';
              job.error = error.message;
            } finally { if (active === id) { active = undefined; activeChild = undefined; } }
          });
        } catch (error) { job.state = 'failed'; job.error = error.message; active = undefined; }
        if (job.state === 'failed') return json(res, 500, { error: job.error || 'Guided QA could not start.' });
        return json(res, 202, { id, state: job.state });
      }
      const match = /^\/api\/(scans|guided-runs)\/([^/]+)(?:\/(report|artifacts)(?:\/([^/]+))?)?$/.exec(path);
      if (!match || !idPattern.test(match[2])) return json(res, 404, { error: 'Not found.' });
      const job = jobs.get(match[2]);
      if (job && (match[1] === 'guided-runs') !== (job.kind === 'guided')) return json(res, 404, { error: 'Scan not found.' });
      if (!job) return json(res, 404, { error: match[1] === 'guided-runs' ? 'Guided run not found.' : 'Scan not found.' });
      if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed.' });
      if (!match[3]) return json(res, 200, { id: job.id, target: job.target, preset: job.preset, state: job.state, diagnostics: job.diagnostics, error: job.error });
      if (job.state !== 'completed') return json(res, 409, { error: 'Report is not ready.' });
      const reportFilesForJob = () => job.kind === 'guided' ? guidedReportFiles(job) : reportFiles(job);
      if (match[3] === 'report' && !match[4]) return json(res, 200, { id: job.id, files: await reportFilesForJob() });
      if (match[3] === 'artifacts' && match[4] && pngPattern.test(match[4])) {
        const files = await reportFilesForJob();
        const references = screenshotReferences(files[0].value);
        const candidates = [`runs/${basename(job.directory)}/screenshots/${match[4]}`,
          `${relative(cwd, job.directory).split(sep).join('/')}/screenshots/${match[4]}`];
        if (!candidates.some(reference => references.has(reference))) return json(res, 404, { error: 'Screenshot is not referenced by this report.' });
        if (!inside(await realpath(join(job.directory, 'screenshots')), await realpath(job.directory))) throw new Error('Screenshot directory is outside this run.');
        const bytes = await boundedFile(join(job.directory, 'screenshots', match[4]), join(job.directory, 'screenshots'), maxPng, true);
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': bytes.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return res.end(bytes);
      }
      return json(res, 404, { error: 'Not found.' });
    } catch (error) {
      if (v2Request) return json(res, 503, { error: 'V2 results are unavailable.' });
      return json(res, 500, { error: error.message || 'Bridge error.' });
    }
  });
  return { server, jobs, listen: async () => {
    if (v2Manifest) {
      v2 ??= openV2(resolve(v2Manifest), engineRoot).catch(() => undefined);
      await v2;
    }
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  }, close: () => new Promise(resolve => {
    closing = true;
    if (activeChild) stopChild(activeChild);
    void v2?.then(x => x?.close(), () => undefined);
    server.closeAllConnections();
    server.close(resolve);
  }) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.loadEnvFile(join(here, '../.env')); } catch { /* no .env: GROQ_API_KEY may come from the shell */ }
  const bridge = createBridge({ port: Number(process.env.PORT || 5175) });
  await bridge.listen();
  console.log('Scan bridge listening on http://127.0.0.1:5175');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await bridge.close(); process.exit(0); });
}
