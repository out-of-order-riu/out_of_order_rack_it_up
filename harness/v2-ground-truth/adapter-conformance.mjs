// Cross-check: do the Playwright adapter's real event logs pass Person B's validity rules?
// Runs one adapter spec per role, builds AttemptSchema records from the event file and Playwright's
// JSON report, and grades each with assessAttempt. Not a coordinator: no fixture lifecycle, no verdict.
// Run `npm run build` at the repository root and `npm ci` in adapters/playwright first.
//
// usage: node harness/v2-ground-truth/adapter-conformance.mjs <case.json> <spec> [roles=native,control,treatment]
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessAttempt } from '../../dist/v2/domain/adjudicate.js';
import { AttemptSchema, CaseSchema, EventSchema, ROLE_SCHEDULE } from '../../dist/v2/domain/schemas.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const adapterDir = path.join(root, 'adapters', 'playwright');
const [caseFile, spec, rolesArg = 'native,control,treatment'] = process.argv.slice(2);
if (!caseFile || !spec) {
  console.error('usage: adapter-conformance.mjs <case.json> <spec> [roles]');
  process.exit(2);
}
const kase = CaseSchema.parse(JSON.parse(readFileSync(caseFile, 'utf8')));
const cli = path.join(adapterDir, 'node_modules', '@playwright', 'test', 'cli.js');
const outDir = path.join(adapterDir, '.attempts');
mkdirSync(outDir, { recursive: true });

/** Named assertion results and whether anything failed outside them, from Playwright's JSON report. */
function readReport(file) {
  const report = JSON.parse(readFileSync(file, 'utf8'));
  const results = [];
  const walkSuites = s => { for (const sp of s.specs ?? []) for (const t of sp.tests) results.push(...t.results); (s.suites ?? []).forEach(walkSuites); };
  report.suites.forEach(walkSuites);
  if (results.length !== 1) return { status: results.length ? 'failed' : 'skipped', assertions: [], failedOutsideAssertions: results.length > 1 };
  const [result] = results;
  const assertions = [];
  const walkSteps = steps => { for (const st of steps ?? []) {
    if (st.title.startsWith('ooo:assert:')) assertions.push({ id: st.title.slice('ooo:assert:'.length), status: st.error ? 'failed' : 'passed' });
    walkSteps(st.steps);
  } };
  walkSteps(result.steps);
  const status = result.status === 'timedOut' ? 'timedOut' : result.status === 'interrupted' ? 'interrupted' : result.status === 'skipped' ? 'skipped' : result.status === 'passed' ? 'passed' : 'failed';
  return { status, assertions, failedOutsideAssertions: status === 'failed' && !assertions.some(a => a.status === 'failed') };
}

const jobId = 'conformance-' + Date.now();
let failures = 0;
for (const role of rolesArg.split(',')) {
  const attemptId = randomUUID();
  const events = path.join(outDir, attemptId + '.ndjson');
  const reportFile = path.join(outDir, attemptId + '.json');
  const started = Date.now();
  const run = spawnSync(process.execPath, [cli, 'test', spec, '--workers=1', '--retries=0', '--reporter=json'], {
    cwd: adapterDir, encoding: 'utf8', timeout: kase.timing.attemptDeadlineMs,
    env: { ...process.env, OUTOFORDER_SCHEDULE: ROLE_SCHEDULE[role], OUTOFORDER_ROLE: role, OUTOFORDER_ATTEMPT_ID: attemptId,
      OUTOFORDER_EVENT_FILE: events, PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile },
  });
  let eventLog = { status: 'missing', events: [] };
  if (existsSync(events)) {
    const parsed = readFileSync(events, 'utf8').trimEnd().split('\n').filter(Boolean).map(l => EventSchema.safeParse(JSON.parse(l)));
    eventLog = { status: parsed.every(p => p.success) ? 'ok' : 'invalid', events: parsed.filter(p => p.success).map(p => p.data) };
  }
  const test = existsSync(reportFile) ? readReport(reportFile) : { status: 'not-run', assertions: [], failedOutsideAssertions: false };
  const attempt = AttemptSchema.parse({
    schemaVersion: 1, attemptId, jobId, caseId: kase.id, planDigest: '0'.repeat(64), role, schedule: ROLE_SCHEDULE[role],
    ...(role.startsWith('confirm-') ? { pairIndex: 0 } : {}),
    startedAt: new Date(started).toISOString(), durationMs: Date.now() - started,
    fixture: { reset: 'ok', ready: 'ok', cleanup: 'ok', revision: null },
    runner: { exitCode: run.status, signal: run.signal, timedOut: run.error?.code === 'ETIMEDOUT', cancelled: false },
    test, eventLog,
  });
  const verdict = assessAttempt(kase, attempt, null);
  if (!verdict.valid) failures++;
  console.log(`${role.padEnd(18)} exit ${run.status} test ${test.status.padEnd(7)} events ${eventLog.status}/${eventLog.events.length} -> ` +
    (verdict.valid ? `valid, ${verdict.outcome}${verdict.failedAssertion ? ` (${verdict.failedAssertion})` : ''}` : `INVALID ${verdict.code}: ${verdict.observation}`));
}
process.exit(failures ? 1 : 0);
