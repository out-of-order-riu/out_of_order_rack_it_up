/**
 * The V2 coordinator: runs one case through the protocol (docs/v2/protocol.md §4) and records everything.
 * Each attempt is its own `playwright test` run with one worker and no retries, from a fresh fixture.
 * Nothing here decides a verdict: the pure adjudicator does, from the recorded attempts.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { adjudicateCase, assessAttempt, refuseCase, supportCode, type JobEnd } from '../domain/adjudicate.js';
import { checkGrant, isLoopbackOrigin, planDigest, sha256Hex } from '../domain/approval.js';
import type { AttemptRole, FailureCode } from '../domain/failureCodes.js';
import { AttemptSchema, EventSchema, ROLE_SCHEDULE, TERMINAL_JOB_STATES, type AdapterEvent, type Attempt, type Case, type Manifest, type Verdict } from '../domain/schemas.js';
import type { EvidenceStore } from '../evidence/store.js';
import type { JobRow, Ledger } from '../ledger/ledger.js';
import { projectScope } from '../project.js';
import { cleanEnv, checkSelection, locateRunner, readReport, selectionArgs, type RunnerLocation } from './playwright.js';
import { runProcess, type ProcessResult } from './process.js';
import { READ_LEASE_PREFIX, removeRecoveredEndpoint, startReadEndpoint } from './readEndpoint.js';
import type { ReadEndpoint } from './readWire.js';

export interface CoordinatorDeps {
  ledger: Ledger;
  store: EvidenceStore;
  /** Scratch space for event files and Playwright reports; removed after each job. */
  workDir: string;
  versions: { outoforder: string; adapter: string; adapterRunnerRange: string };
  log?: (line: string) => void;
}

export interface RunRequest {
  /** Directory of the manifest; test files and fixture commands are relative to it. */
  root: string;
  manifest: Manifest;
  caseId: string;
  /** Idempotency key: the same key and plan return the existing job instead of starting another. */
  requestKey: string;
  /** The developer's local approval for this exact plan, or null. */
  grant: unknown;
  verifyFix?: boolean;
  signal?: AbortSignal;
  /** Whole-job deadline. Defaults to twice the worst case of the attempt deadlines. */
  jobDeadlineMs?: number;
}

export interface RunResult { job: JobRow; verdict: Verdict | null; created: boolean }

const LEASE_TTL_MS = 30_000;
const POLL_MS = 500;

/** Everything a plan digest covers, computed the same way for `plan`, `approve` and `run`. */
export function describePlan(root: string, manifest: Manifest, c: Case, adapterVersion: string) {
  const located = locateRunner(root, c);
  const testFileSha256 = located.ok || located.code !== 'TEST_NOT_FOUND' ? sha256Hex(readFileSync(path.resolve(root, c.test.file), 'utf8')) : sha256Hex('');
  const configSha256 = located.ok && located.runner.config ? sha256Hex(readFileSync(located.runner.config, 'utf8')) : sha256Hex('');
  return {
    located,
    origin: manifest.target.origin,
    planDigest: planDigest({ case: c, testFileSha256, configSha256, adapterVersion }),
    maxAttempts: 1 + c.budget.controls + 2 + 2 * c.budget.confirmations,
  };
}

const printable = (s: string) => Array.from(s).filter(ch => ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f).join('');
const lastLine = (text: string) => printable(text.trim().split(/\r?\n/).at(-1) ?? '').slice(0, 200) || null;
const ok = (r: ProcessResult) => r.exitCode === 0 && !r.timedOut && !r.cancelled && r.spawnError === null;

function readEvents(file: string): Attempt['eventLog'] {
  if (!existsSync(file)) return { status: 'missing', events: [] };
  const lines = readFileSync(file, 'utf8').split('\n').filter(l => l.trim() !== '');
  const parsed = lines.slice(0, 20_000).map(l => { try { return EventSchema.safeParse(JSON.parse(l)); } catch { return { success: false as const }; } });
  return { status: parsed.every(p => p.success) && lines.length <= 20_000 ? 'ok' : 'invalid', events: parsed.flatMap(p => (p.success ? [p.data] : [])) };
}

/** How long the treatment held the earlier read: the sham holds it as long, in forward order. */
function heldFor(a: Attempt | undefined, op: string): number {
  const ev = a?.eventLog.events ?? [];
  const ref = (ev.find(e => e.type === 'request' && e.op === op) as Extract<AdapterEvent, { type: 'request' }> | undefined)?.ref;
  const held = ev.find(e => e.type === 'held' && e.ref === ref);
  const released = ev.find(e => e.type === 'released' && e.ref === ref);
  return held && released ? Math.max(0, Math.round(released.t - held.t)) : 0;
}

export async function runCase(deps: CoordinatorDeps, req: RunRequest): Promise<RunResult> {
  const { ledger, store } = deps;
  const log = deps.log ?? (() => undefined);
  const c = req.manifest.cases.find(x => x.id === req.caseId);
  if (!c) throw new Error(`no case ${req.caseId} in the manifest`);
  const project = req.manifest.project;
  const scope = projectScope(realpathSync.native(req.root), project);
  const plan = describePlan(req.root, req.manifest, c, deps.versions.adapter);

  const fixtureName = project;
  if (ledger.leaseState(fixtureName) === 'quarantined') throw new Error(`fixture ${fixtureName} is quarantined; run \`outoforder test reset\` first`);

  const { job, created } = ledger.createJob({ project, projectScope: scope, planDigest: plan.planDigest, requestKey: req.requestKey });
  if (!created) {
    const verdict = TERMINAL_JOB_STATES.includes(job.state) ? await store.readVerdict(job.id, c.id).catch(() => null) : null;
    return { job, verdict, created };
  }
  await store.writeCase(job.id, c);
  ledger.transition(job.id, 'preparing');
  const finishRefused = async (code: FailureCode, why: string) => {
    log(`refused: ${code} (${why})`);
    const verdict = refuseCase({ jobId: job.id, planDigest: plan.planDigest, case: c, code });
    await store.writeVerdict(verdict);
    ledger.recordVerdict(verdict);
    ledger.transition(job.id, 'finalizing');
    ledger.transition(job.id, 'completed', code);
    return { job: ledger.getJob(job.id) as JobRow, verdict, created };
  };

  // Protocol §2: the envelope, before anything of the developer's runs.
  const unsupported = supportCode(c);
  if (unsupported) return finishRefused(unsupported, 'outside the version 1 envelope');
  if (!isLoopbackOrigin(plan.origin)) return finishRefused('TARGET_NOT_AUTHORIZED', 'the target is not a loopback origin');
  const grant = checkGrant(req.grant, { project, projectScope: scope, caseId: c.id, planDigest: plan.planDigest, origin: plan.origin, now: new Date() });
  if (!grant.ok) return finishRefused('TARGET_NOT_AUTHORIZED', `approval ${grant.reason}; run \`outoforder test approve\``);
  if (!plan.located.ok) return finishRefused(plan.located.code, plan.located.observation);
  const runner: RunnerLocation = plan.located.runner;
  if (runner.version !== deps.versions.adapterRunnerRange) return finishRefused('UNSUPPORTED_RUNNER', `@playwright/test ${runner.version}; the adapter supports ${deps.versions.adapterRunnerRange}`);

  const work = path.join(deps.workDir, job.id);
  mkdirSync(work, { recursive: true });
  let endpoint: ReadEndpoint | undefined;
  try {
    // Hold the lease from here on: it is also how other coordinators sharing this ledger see the job is alive.
    let holder = `pid-${process.pid}-${randomUUID()}`;
    const lease = ledger.acquireLease(fixtureName, job.id, holder, LEASE_TTL_MS);
    if (!lease.ok) {
      ledger.transition(job.id, 'failed', lease.reason === 'held' ? `fixture held by ${lease.jobId}` : 'fixture quarantined');
      return { job: ledger.getJob(job.id) as JobRow, verdict: await finishVerdict('failed'), created };
    }
    // Cancellation, lost leases and the job deadline all end the job through one abort signal.
    const abort = new AbortController();
    // Holders, not plain lets: they change inside callbacks, which TypeScript's narrowing cannot see.
    const ended = { reason: null as 'cancelled' | 'deadline' | 'lease-lost' | null, cleanupFailed: false };
    const aborted = () => abort.signal.aborted;
    const end = (why: NonNullable<typeof ended.reason>) => { if (!ended.reason) { ended.reason = why; abort.abort(); } };
    req.signal?.addEventListener('abort', () => { end('cancelled'); }, { once: true });
    if (req.signal?.aborted) end('cancelled');
    const deadline = req.jobDeadlineMs ?? 2 * plan.maxAttempts * c.timing.attemptDeadlineMs;
    const deadlineTimer = setTimeout(() => { end('deadline'); }, deadline);
    let beat = Date.now();
    const poll = setInterval(() => {
      if (ledger.getJob(job.id)?.state === 'cancelled') end('cancelled');
      if (Date.now() - beat > LEASE_TTL_MS / 6) {
        beat = Date.now();
        if (!ledger.heartbeat(fixtureName, holder, LEASE_TTL_MS)) end('lease-lost');
      }
    }, POLL_MS);

    const attempts: Attempt[] = [];
    execute: try {
      try {
        endpoint = await startReadEndpoint({ project, projectScope: scope, ledger, store }, job.id,
          () => ledger.liveLease(fixtureName, job.id) === holder);
        const advertised = READ_LEASE_PREFIX + holder;
        if (ledger.renameLiveLease(fixtureName, holder, advertised)) holder = advertised;
        else { endpoint.close(); endpoint = undefined; end('lease-lost'); }
      } catch {
        endpoint?.close();
        endpoint = undefined;
        log('live reads are unavailable; stored results remain available');
      }
      if (aborted()) break execute;
      const selection = await checkSelection(runner, c, path.join(work, 'list.json'), c.timing.attemptDeadlineMs, abort.signal);
      if (aborted()) break execute;
      if (!selection.ok) {
        ledger.releaseLease(fixtureName, holder, 'verified'); // nothing of the fixture ran
        return await finishRefused(selection.code, selection.observation);
      }

      const source = await runProcess(['git', 'rev-parse', 'HEAD'], { cwd: req.root, timeoutMs: 10_000 });
      const revision = ok(source) && /^[0-9a-f]{7,64}$/.test(source.stdout.trim()) ? source.stdout.trim() : null;
      const caseFile = path.join(work, 'case.json');
      writeFileSync(caseFile, JSON.stringify(c), { mode: 0o600 });

      const attempt = async (role: AttemptRole, pairIndex?: number): Promise<Attempt> => {
        const attemptId = randomUUID();
        const startedAt = new Date();
        const fixture: Attempt['fixture'] = { reset: 'not-run', ready: 'not-run', cleanup: 'not-run', revision: null };
        let runnerResult: Attempt['runner'] = { exitCode: null, signal: null, timedOut: false, cancelled: aborted() };
        let test: Attempt['test'] = { status: 'not-run', assertions: [], failedOutsideAssertions: false };
        let eventLog: Attempt['eventLog'] = { status: 'missing', events: [] };
        const step = (argv: string[]) => runProcess(argv, { cwd: req.root, env: cleanEnv(), timeoutMs: c.timing.attemptDeadlineMs, signal: abort.signal });

        const reset = await step(c.fixture.reset);
        fixture.reset = ok(reset) ? 'ok' : 'failed';
        if (fixture.reset === 'ok') {
          const ready = await step(c.fixture.ready);
          fixture.ready = ok(ready) ? 'ok' : 'failed';
          fixture.revision = fixture.ready === 'ok' ? lastLine(ready.stdout) : null;
        }
        if (fixture.ready === 'ok' && !aborted()) {
          const eventFile = path.join(work, `${attemptId}.ndjson`);
          const reportFile = path.join(work, `${attemptId}.json`);
          const run = await runProcess([process.execPath, runner.cli, 'test', ...selectionArgs(runner, c), '--workers=1', '--retries=0', '--reporter=json'], {
            cwd: runner.cwd, timeoutMs: c.timing.attemptDeadlineMs, signal: abort.signal,
            env: {
              ...cleanEnv(), PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile,
              OUTOFORDER_SCHEDULE: ROLE_SCHEDULE[role], OUTOFORDER_ROLE: role, OUTOFORDER_ATTEMPT_ID: attemptId,
              OUTOFORDER_EVENT_FILE: eventFile, OUTOFORDER_CASE_FILE: caseFile, OUTOFORDER_ORIGIN: plan.origin,
              ...(role === 'sham' ? { OUTOFORDER_SHAM_HOLD_MS: String(heldFor(attempts.find(a => a.role === 'treatment'), c.pair.earlier)) } : {}),
            },
          });
          runnerResult = { exitCode: run.exitCode, signal: run.signal, timedOut: run.timedOut, cancelled: run.cancelled };
          eventLog = readEvents(eventFile);
          test = readReport(reportFile);
        }
        // Cleanup always runs, even after a cancel, with its own deadline: never leave the fixture dirty.
        const cleanup = await runProcess(c.fixture.cleanup, { cwd: req.root, env: cleanEnv(), timeoutMs: c.timing.attemptDeadlineMs });
        fixture.cleanup = ok(cleanup) ? 'ok' : 'failed';
        ended.cleanupFailed ||= fixture.cleanup === 'failed';

        const record = AttemptSchema.parse({
          schemaVersion: 1, attemptId, jobId: job.id, caseId: c.id, planDigest: plan.planDigest, role, schedule: ROLE_SCHEDULE[role],
          ...(pairIndex === undefined ? {} : { pairIndex }), startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(),
          fixture, runner: runnerResult, test, eventLog,
        });
        const start = eventLog.events.find(e => e.type === 'attempt-start');
        const versions = {
          outoforder: deps.versions.outoforder, node: process.version,
          runner: start?.runnerVersion ?? runner.version, browser: start?.browserVersion ?? 'unknown', adapter: start?.adapterVersion ?? deps.versions.adapter,
        };
        await store.writeAttempt(record, { sequence: attempts.length, source: { revision, dirtyDigest: null }, versions, seed: null });
        if (!TERMINAL_JOB_STATES.includes(ledger.getJob(job.id)?.state ?? 'cancelled')) {
          ledger.recordAttempt({ jobId: job.id, attemptId, caseId: c.id, role, sequence: attempts.length });
        }
        attempts.push(record);
        const verdict = assessAttempt(c, record, attempts[0]?.fixture.revision ?? null);
        log(`${String(attempts.length).padStart(2)} ${role.padEnd(17)} ${verdict.valid ? verdict.outcome + (verdict.failedAssertion ? ` (${verdict.failedAssertion})` : '') : `invalid ${verdict.code}`}`);
        return record;
      };
      const passed = (a: Attempt) => { const r = assessAttempt(c, a, attempts[0]?.fixture.revision ?? null); return r.valid && r.outcome === 'passed'; };
      const move = (to: 'control' | 'treatment' | 'confirming') => {
        // A cancel from another process may land between polls: honour it instead of moving a terminal job.
        if (ledger.getJob(job.id)?.state === 'cancelled') end('cancelled');
        if (!aborted()) ledger.transition(job.id, to);
      };

      // §4: the fixed sequence. Stops where the adjudicator would already decide; nothing is retried.
      sequence: {
        if (!passed(await attempt('native'))) break sequence;
        move('control');
        for (let i = 0; i < c.budget.controls; i++) if (aborted() || !passed(await attempt('control'))) break sequence;
        move('treatment');
        if (aborted()) break sequence;
        const t = assessAttempt(c, await attempt('treatment'), attempts[0]?.fixture.revision ?? null);
        if (!t.valid || t.outcome === 'unnamed-failure' || (t.outcome === 'passed' && !req.verifyFix)) break sequence;
        if (t.outcome === 'violated' && (aborted() || !passed(await attempt('sham')))) break sequence;
        move('confirming');
        // Every pair runs in full so the record is never a malformed pair; order alternates per pair.
        for (let i = 0; i < c.budget.confirmations && !aborted(); i++) {
          const order: AttemptRole[] = i % 2 === 0 ? ['confirm-control', 'confirm-treatment'] : ['confirm-treatment', 'confirm-control'];
          for (const role of order) await attempt(role, i);
        }
      }
    } catch (error) {
      // An OutOfOrder bug, not an app result: fail the job, quarantine the fixture (its state is unknown), rethrow.
      if (!TERMINAL_JOB_STATES.includes(ledger.getJob(job.id)?.state ?? 'failed')) ledger.transition(job.id, 'failed', 'coordinator error');
      try { ledger.releaseLease(fixtureName, holder, 'failed'); } catch { /* lease already gone */ }
      throw error;
    } finally {
      clearInterval(poll);
      clearTimeout(deadlineTimer);
    }

    const state = ledger.getJob(job.id)?.state ?? 'interrupted';
    let jobEnd: JobEnd = 'completed';
    if (state === 'interrupted' || state === 'failed') {
      jobEnd = state; // ended elsewhere (another coordinator's recovery): record what ran, change nothing
    } else if (ended.reason === 'cancelled' || state === 'cancelled') {
      jobEnd = 'cancelled';
      if (state !== 'cancelled') ledger.transition(job.id, 'cancelled', 'cancelled by the user');
    } else if (ended.reason === 'deadline') {
      jobEnd = 'deadline-exceeded';
      ledger.transition(job.id, 'failed', 'job deadline exceeded');
    } else if (ended.reason === 'lease-lost') {
      jobEnd = 'failed';
      ledger.transition(job.id, 'failed', 'fixture lease lost');
    } else {
      ledger.transition(job.id, 'finalizing');
    }
    const verdict = adjudicateCase({ jobId: job.id, planDigest: plan.planDigest, case: c, attempts, end: jobEnd, ...(req.verifyFix ? { verifyFix: true } : {}) });
    if (!ledger.verdicts(job.id).some(v => v.caseId === c.id)) {
      await store.writeVerdict(verdict);
      ledger.recordVerdict(verdict);
    }
    if (jobEnd === 'completed') ledger.transition(job.id, 'completed');
    if (ended.reason !== 'lease-lost' && ledger.leaseState(fixtureName) === 'held') {
      try { ledger.releaseLease(fixtureName, holder, ended.cleanupFailed ? 'failed' : 'verified'); } catch { /* taken over: stays as the ledger says */ }
    }
    log(`verdict: ${verdict.disposition}${verdict.code ? ` ${verdict.code}` : ''}${verdict.violatedAssertion ? ` (${verdict.violatedAssertion})` : ''}`);
    return { job: ledger.getJob(job.id) as JobRow, verdict, created };
  } finally {
    endpoint?.close();
    rmSync(work, { recursive: true, force: true });
  }

  async function finishVerdict(endState: JobEnd) {
    const verdict = adjudicateCase({ jobId: job.id, planDigest: plan.planDigest, case: c as Case, attempts: [], end: endState });
    await store.writeVerdict(verdict);
    ledger.recordVerdict(verdict);
    return verdict;
  }
}

/** On start: every job a dead coordinator left running is interrupted, and gets a verdict from what it recorded. */
export async function recoverJobs(deps: Pick<CoordinatorDeps, 'ledger' | 'store'>): Promise<Verdict[]> {
  const out: Verdict[] = [];
  // Grace period: a job between creation and its first lease is not abandoned yet.
  for (const job of deps.ledger.recoverInterrupted(LEASE_TTL_MS)) {
    if (job.projectScope) removeRecoveredEndpoint(job.projectScope, job.id);
    const have = new Set(deps.ledger.verdicts(job.id).map(v => v.caseId));
    const { attempts } = await deps.store.listAttempts(job.id);
    for (const c of await deps.store.listCases(job.id)) {
      if (have.has(c.id)) continue;
      const verdict = adjudicateCase({ jobId: job.id, planDigest: job.planDigest, case: c, attempts: attempts.filter(a => a.caseId === c.id), end: 'interrupted' });
      await deps.store.writeVerdict(verdict);
      deps.ledger.recordVerdict(verdict);
      out.push(verdict);
    }
  }
  return out;
}
