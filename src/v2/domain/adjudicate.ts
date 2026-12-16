/**
 * Pure adjudication for protocol version 1 (docs/v2/protocol.md). No I/O, no clocks, no randomness.
 * Every verdict is parsed with VerdictSchema before it is returned, so a bug here fails loudly
 * instead of emitting a verdict the contract forbids.
 */
import { FAILURE_CODES, FUNNEL_STAGES, ROLE_STAGE, stageFor, type AttemptRole, type FailureCode, type FunnelStage } from './failureCodes.js';
import { VerdictSchema, type AdapterEvent, type Attempt, type Case, type Verdict } from './schemas.js';

export const SUPPORTED_FAMILY = 'read-pair-reorder';
const READ_ONLY = new Set(['GET', 'HEAD']);

export type Outcome = 'passed' | 'violated' | 'unnamed-failure';
export type Assessment =
  | { valid: true; outcome: Outcome; failedAssertion?: string; unmatched: number }
  | { valid: false; code: FailureCode; observation: string; unmatched: number };

/** How the job ended. Anything but `completed` means missing attempts are the job's fault, never the app's. */
export type JobEnd = 'completed' | 'cancelled' | 'interrupted' | 'deadline-exceeded' | 'failed';

/** Protocol §2, the parts decidable from the manifest. Origin authorization and runner support are the coordinator's. */
export function supportCode(c: Case): FailureCode | null {
  if (c.family !== SUPPORTED_FAMILY) return 'UNSUPPORTED_FAMILY';
  if (c.operations.length !== 2 || c.operations.some(o => !READ_ONLY.has(o.method))) return 'UNSUPPORTED_OPERATION';
  return null;
}

const strip = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

/** Protocol §5: validity checks in order; the first failure names the attempt's code. Then the outcome. */
export function assessAttempt(c: Case, a: Attempt, firstRevision: string | null): Assessment {
  const events = a.eventLog.events;
  const unmatched = events.filter(e => e.type === 'request' && e.op === null).length;
  const bad = (code: FailureCode, observation: string): Assessment => ({ valid: false, code, observation, unmatched });

  if (a.fixture.reset !== 'ok') return bad('FIXTURE_RESET_FAILED', `fixture reset: ${a.fixture.reset}`);
  if (a.fixture.ready !== 'ok') return bad('FIXTURE_NOT_READY', `fixture ready: ${a.fixture.ready}`);
  const expected = c.fixture.revision ?? firstRevision;
  if (expected !== null && a.fixture.revision !== expected) return bad('FIXTURE_DRIFT', 'fixture revision differs from the case’s expected revision');
  // Only the experiment window counts: a test may log in on purpose before the first declared read.
  const firstRead = events.find(e => e.type === 'request' && (e.op === c.pair.earlier || e.op === c.pair.later));
  if (c.session && firstRead && events.some(e => e.type === 'navigation' && e.seq > firstRead.seq && strip(e.path) === strip(c.session?.loginPath ?? ''))) {
    return bad('SESSION_EXPIRED', 'the page navigated to the declared login path during the experiment');
  }
  if (a.runner.timedOut || a.test.status === 'timedOut') return bad('ATTEMPT_TIMEOUT', 'the runner or the test hit its deadline');
  // Playwright exits 1 when a test fails; anything else, or no exit at all, is a crash.
  if (a.runner.signal !== null || a.runner.exitCode === null || a.runner.exitCode > 1 || a.runner.exitCode < 0) {
    return bad('WORKER_CRASHED', `runner exit ${a.runner.exitCode ?? 'none'}${a.runner.signal ? `, signal ${a.runner.signal}` : ''}`);
  }
  if (a.test.status === 'not-run' || a.test.status === 'interrupted') return bad('WORKER_CRASHED', `test status ${a.test.status}`);
  if (a.test.status === 'skipped') return bad('TEST_NOT_FOUND', 'the selected test was skipped');

  const logProblem = eventLogProblem(a, events);
  if (logProblem) return bad('EVENT_LOG_INVALID', logProblem);

  const { earlier: A, later: B } = c.pair;
  const requests = (op: string) => events.filter(e => e.type === 'request' && e.op === op);
  for (const op of [A, B]) {
    const n = requests(op).length;
    if (n === 0) return bad('OPERATION_NOT_OBSERVED', `no request matched ${op}`);
    if (n > 1) return bad('OPERATION_AMBIGUOUS', `${n} requests matched ${op}`);
  }
  const ref = (op: string) => (requests(op)[0] as Extract<AdapterEvent, { type: 'request' }>).ref;
  const find = (type: AdapterEvent['type'], op: string) => events.find(e => e.type === type && 'ref' in e && e.ref === ref(op));
  const seq = (type: AdapterEvent['type'], op: string) => find(type, op)?.seq;

  const failedA = find('request-failed', A);
  if (failedA && failedA.type === 'request-failed' && failedA.reason === 'aborted-by-page') {
    return bad('EARLIER_CANCELLED_BY_APP', `the page aborted ${A} before it was delivered`);
  }
  const instrumented = a.schedule !== 'native';
  for (const op of [A, B]) {
    if (find('request-failed', op)) return bad('LOST_RESPONSE', `${op} failed before delivery`);
    if (seq('delivered', op) === undefined) return bad('LOST_RESPONSE', `${op} was never delivered`);
    if (instrumented && seq('held', op) !== undefined && seq('released', op) === undefined) return bad('LOST_RESPONSE', `${op} was held and never released`);
  }

  if (instrumented) {
    const issuedB = seq('request', B) as number;
    const deliveredA = seq('delivered', A) as number;
    if (issuedB > deliveredA) return bad('NO_OVERLAP', `${B} was issued (seq ${issuedB}) after ${A} was delivered (seq ${deliveredA})`);
    const [hA, hB, rA, rB] = [seq('held', A), seq('held', B), seq('released', A), seq('released', B)];
    const reverse = a.schedule === 'reverse';
    const notApplied: FailureCode = reverse ? 'NOOP_TREATMENT' : 'SCHEDULE_NOT_APPLIED';
    if (hA === undefined || hB === undefined || rA === undefined || rB === undefined) return bad(notApplied, 'a declared response was not held and released by the adapter');
    const dA = deliveredA;
    const dB = seq('delivered', B) as number;
    const releasedInOrder = reverse ? rB < rA : rA < rB;
    const deliveredInOrder = reverse ? dB < dA : dA < dB;
    if (!releasedInOrder) return bad(notApplied, `release order does not match the ${a.schedule} schedule`);
    if (!deliveredInOrder) return bad(notApplied, `browser delivery order does not match the ${a.schedule} schedule`);
    if (reverse && c.renderSignal) {
      const rendered = events.find(e => e.type === 'checkpoint' && e.name === c.renderSignal);
      if (!rendered || rendered.seq > rA) return bad('LATER_NOT_RENDERED', `${c.renderSignal} was not observed before ${A} was released`);
    }
  }
  if (a.fixture.cleanup !== 'ok') return bad('FIXTURE_CLEANUP_FAILED', `fixture cleanup: ${a.fixture.cleanup}`);

  // Outcome. A failure outside named assertions is never attributed to one.
  const failed = c.assertions.find(id => a.test.assertions.some(r => r.id === id && r.status === 'failed'));
  if (a.test.failedOutsideAssertions && !failed) return { valid: true, outcome: 'unnamed-failure', unmatched };
  if (failed) return { valid: true, outcome: 'violated', failedAssertion: failed, unmatched };
  const missing = c.assertions.find(id => !a.test.assertions.some(r => r.id === id && r.status === 'passed'));
  if (missing) return bad('ASSERTION_NOT_REPORTED', `assertion ${missing} was not reported as passed or failed`);
  // The runner says failed but no named assertion did, and it reported no outside failure: do not guess.
  if (a.test.status === 'failed') return { valid: true, outcome: 'unnamed-failure', unmatched };
  return { valid: true, outcome: 'passed', unmatched };
}

function eventLogProblem(a: Attempt, events: AdapterEvent[]): string | null {
  if (a.eventLog.status !== 'ok') return `event log ${a.eventLog.status}`;
  if (events.length < 2) return 'event log has fewer than two events';
  if (events.some((e, i) => e.seq !== i)) return 'sequence numbers are not 0, 1, 2, … without gaps';
  if (events.some((e, i) => i > 0 && e.t < (events[i - 1] as AdapterEvent).t)) return 'event times go backwards';
  const first = events[0] as AdapterEvent;
  const last = events[events.length - 1] as AdapterEvent;
  if (first.type !== 'attempt-start' || events.filter(e => e.type === 'attempt-start').length !== 1) return 'missing or repeated attempt-start';
  if (last.type !== 'attempt-end' || events.filter(e => e.type === 'attempt-end').length !== 1) return 'missing or repeated attempt-end';
  if (first.role !== a.role || first.schedule !== a.schedule) return 'attempt-start role or schedule differs from the attempt record';
  const refs = new Map<string, string | null>();
  for (const e of events) {
    if (e.type === 'request') {
      if (refs.has(e.ref)) return `request reference ${e.ref} reused`;
      refs.set(e.ref, e.op);
    } else if ('ref' in e && (!refs.has(e.ref) || refs.get(e.ref) !== e.op)) {
      return `${e.type} for ${e.ref} does not follow its request`;
    }
  }
  return null;
}

/**
 * Protocol §2: a case the coordinator refused before any attempt ran (target not authorized,
 * unsupported runner, test not found or ambiguous). Only case-scope codes apply.
 */
export function refuseCase(input: { jobId: string; planDigest: string; case: Case; code: FailureCode }): Verdict {
  if (FAILURE_CODES[input.code].scope !== 'case') throw new Error(`${input.code} is not a case-scope code`);
  const zero = { run: 0, valid: 0, violated: 0 };
  return VerdictSchema.parse({
    schemaVersion: 1, protocolVersion: 1, jobId: input.jobId, caseId: input.case.id, planDigest: input.planDigest,
    disposition: FAILURE_CODES[input.code].disposition, code: input.code, stoppedAt: stageFor(input.code),
    counts: { native: zero, control: zero, treatment: zero, sham: zero, 'confirm-control': zero, 'confirm-treatment': zero },
    unmatchedRequests: 0, attemptIds: [],
  });
}

export interface AdjudicationInput {
  jobId: string;
  planDigest: string;
  case: Case;
  /** Every attempt of this case, in execution order. */
  attempts: Attempt[];
  end: JobEnd;
  /**
   * Fix verification (protocol §6): the case had a confirmed finding, so a passing treatment is not
   * enough. The confirmation pairs run anyway and every treatment must pass.
   */
  verifyFix?: boolean;
}

/** Protocol §4: walk the fixed sequence and stop at the first rule that decides the case. */
export function adjudicateCase(input: AdjudicationInput): Verdict {
  const { case: c, attempts, jobId, planDigest } = input;
  const counts = Object.fromEntries(
    (['native', 'control', 'treatment', 'sham', 'confirm-control', 'confirm-treatment'] as const).map(r => [r, { run: 0, valid: 0, violated: 0 }]),
  ) as Verdict['counts'];
  const firstRevision = attempts[0]?.fixture.revision ?? null;
  const assessed = attempts.map(a => ({ a, r: assessAttempt(c, a, firstRevision) }));
  for (const { a, r } of assessed) {
    counts[a.role].run++;
    if (r.valid) {
      counts[a.role].valid++;
      if (r.outcome === 'violated') counts[a.role].violated++;
    }
  }
  const base = {
    schemaVersion: 1 as const, protocolVersion: 1 as const, jobId, caseId: c.id, planDigest, counts,
    unmatchedRequests: assessed.reduce((n, { r }) => n + r.unmatched, 0),
    attemptIds: attempts.map(a => a.attemptId),
  };
  const finish = (v: Omit<Verdict, keyof typeof base>): Verdict => VerdictSchema.parse({ ...base, ...v });
  const stop = (code: FailureCode, stoppedAt: FunnelStage, evidence?: { attemptId: string; observation: string }): Verdict =>
    finish({ disposition: FAILURE_CODES[code].disposition, code, stoppedAt, ...(evidence ? { evidence } : {}) });

  const unsupported = supportCode(c);
  if (unsupported) return stop(unsupported, 'supported');

  const foreign = attempts.find(a => a.jobId !== jobId || a.caseId !== c.id || a.planDigest !== planDigest);
  if (foreign) return stop('PROTOCOL_INCOMPLETE', 'reached', { attemptId: foreign.attemptId, observation: 'an attempt belongs to another job, case or plan' });

  /** The record ran out before the protocol decided: blame the job, never the app. */
  const missing = (pending: FunnelStage, what: string): Verdict => {
    const code: FailureCode = input.end === 'cancelled' ? 'JOB_CANCELLED'
      : input.end === 'interrupted' || input.end === 'failed' ? 'JOB_INTERRUPTED'
      : input.end === 'deadline-exceeded' ? 'JOB_DEADLINE_EXCEEDED' : 'PROTOCOL_INCOMPLETE';
    return stop(code, stageFor(code, { pending }), attempts[0] ? { attemptId: (attempts.at(-1) as Attempt).attemptId, observation: `record ends before ${what}` } : undefined);
  };
  const cancelledAt = assessed.find(({ a }) => a.runner.cancelled);
  if (cancelledAt) return stop('JOB_CANCELLED', ROLE_STAGE[cancelledAt.a.role], { attemptId: cancelledAt.a.attemptId, observation: 'attempt was cancelled' });

  const invalid = (x: (typeof assessed)[number], stage: FunnelStage) => {
    const r = x.r as Extract<Assessment, { valid: false }>;
    // An inapplicable code always stops at control-valid (protocol §4 step 7).
    const at = FAILURE_CODES[r.code].disposition === 'inapplicable' ? 'control-valid' : stage;
    return stop(r.code, at, { attemptId: x.a.attemptId, observation: r.observation });
  };
  const ofRole = (role: AttemptRole) => assessed.filter(x => x.a.role === role);

  // 1. Native.
  const native = ofRole('native');
  if (native.length > 1) return stop('PROTOCOL_INCOMPLETE', 'reached', { attemptId: (native[1] as (typeof assessed)[number]).a.attemptId, observation: 'more than one native attempt' });
  const n = native[0];
  if (!n) return missing('reached', 'the native attempt');
  if (!n.r.valid) return invalid(n, 'reached');
  if (n.r.outcome !== 'passed') return stop('NATIVE_FAILED', 'reached', { attemptId: n.a.attemptId, observation: 'the uninstrumented test did not pass' });

  // 2. Forward controls: every one valid and passing. Never replaced.
  const controls = ofRole('control');
  for (const x of controls.slice(0, c.budget.controls)) {
    if (!x.r.valid) return invalid(x, 'control-valid');
    if (x.r.outcome !== 'passed') return stop('CONTROL_FAILED', 'control-valid', { attemptId: x.a.attemptId, observation: 'a forward control did not pass' });
  }
  if (controls.length < c.budget.controls) return missing('control-valid', `${c.budget.controls} forward controls`);

  // 3. Treatment.
  const t = ofRole('treatment')[0];
  if (!t) return missing('intervention-verified', 'the treatment');
  if (!t.r.valid) return invalid(t, 'intervention-verified');
  if (t.r.outcome === 'passed' && !input.verifyFix) return finish({ disposition: 'no-violation-observed', stoppedAt: 'confirmed' });
  if (t.r.outcome === 'unnamed-failure') return finish({ disposition: 'suspected', stoppedAt: 'confirmed' });
  const assertion = t.r.failedAssertion;

  // 4. Sham: if the same delays in forward order also fail, delay alone breaks the test.
  // Fix verification with a passing treatment has no violation to attribute, so it skips the sham.
  if (assertion !== undefined) {
    const s = ofRole('sham')[0];
    if (!s) return missing('evaluated', 'the sham');
    if (!s.r.valid) return invalid(s, 'evaluated');
    if (s.r.outcome !== 'passed') return finish({ disposition: 'timing-sensitive', stoppedAt: 'confirmed', violatedAssertion: assertion });
  }

  // 5. Confirmation pairs, order alternating per pair, each attempt from a fresh reset.
  const pairs: { control: (typeof assessed)[number]; treatment: (typeof assessed)[number] }[] = [];
  const confirm = assessed.filter(x => x.a.role.startsWith('confirm-'));
  for (let i = 0; i < c.budget.confirmations; i++) {
    const members = confirm.filter(x => x.a.pairIndex === i);
    const control = members.find(x => x.a.role === 'confirm-control');
    const treatment = members.find(x => x.a.role === 'confirm-treatment');
    if (members.length > 2 || (members.length === 2 && (!control || !treatment))) {
      return stop('PROTOCOL_INCOMPLETE', 'evaluated', { attemptId: (members[0] as (typeof assessed)[number]).a.attemptId, observation: `confirmation pair ${i} is malformed` });
    }
    if (!control || !treatment) return missing('evaluated', `confirmation pair ${i}`);
    const controlFirst = assessed.indexOf(control) < assessed.indexOf(treatment);
    if (controlFirst !== (i % 2 === 0)) return stop('PROTOCOL_INCOMPLETE', 'evaluated', { attemptId: control.a.attemptId, observation: `confirmation pair ${i} ran in the wrong order` });
    pairs.push({ control, treatment });
  }
  const firstInvalid = pairs.flatMap(p => [p.control, p.treatment]).sort((x, y) => assessed.indexOf(x) - assessed.indexOf(y)).find(x => !x.r.valid);
  if (firstInvalid) return invalid(firstInvalid, 'evaluated');
  const badControl = pairs.find(p => (p.control.r as Extract<Assessment, { valid: true }>).outcome !== 'passed');
  if (badControl) return stop('CONTROL_FAILED', 'evaluated', { attemptId: badControl.control.a.attemptId, observation: 'a confirmation control did not pass' });
  const treatments = pairs.map(p => p.treatment.r as Extract<Assessment, { valid: true }>);
  if (assertion === undefined) {
    // Fix verification: every treatment must pass. Any violation means the defect is still there.
    const again = treatments.find(r => r.outcome === 'violated');
    if (again) return finish({ disposition: 'intermittent', stoppedAt: 'confirmed', violatedAssertion: again.failedAssertion });
    if (treatments.some(r => r.outcome === 'unnamed-failure')) return finish({ disposition: 'suspected', stoppedAt: 'confirmed' });
    return finish({ disposition: 'no-violation-observed', stoppedAt: 'confirmed' });
  }
  const allSame = treatments.every(r => r.outcome === 'violated' && r.failedAssertion === assertion);
  return finish(allSame ? { disposition: 'confirmed', violatedAssertion: assertion } : { disposition: 'intermittent', stoppedAt: 'confirmed', violatedAssertion: assertion });
}

export interface Funnel {
  stages: Record<FunnelStage, number>;
  /** First-stop reasons, one per stopped case. */
  stops: Partial<Record<FailureCode, number>>;
}

/** Protocol §7: a case counts at a stage only if it passed every stage before it. */
export function funnel(verdicts: Verdict[]): Funnel {
  const index = (s: FunnelStage) => FUNNEL_STAGES.indexOf(s);
  const stages = Object.fromEntries(FUNNEL_STAGES.map(s => [s, 0])) as Record<FunnelStage, number>;
  const stops: Partial<Record<FailureCode, number>> = {};
  for (const v of verdicts) {
    for (const s of FUNNEL_STAGES) if (s === 'requested' || v.stoppedAt === undefined || index(v.stoppedAt) > index(s)) stages[s]++;
    if (v.code) stops[v.code] = (stops[v.code] ?? 0) + 1;
  }
  return { stages, stops };
}
