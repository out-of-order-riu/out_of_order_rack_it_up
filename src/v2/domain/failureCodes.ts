/**
 * Stable failure codes for OutOfOrder V2 (protocol version 1, docs/v2/protocol.md).
 * Codes are part of the public evidence contract: never rename or reuse one; add a new code instead.
 */

export const FUNNEL_STAGES = [
  'requested',
  'supported',
  'reached',
  'control-valid',
  'intervention-verified',
  'evaluated',
  'confirmed',
] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export const ATTEMPT_ROLES = [
  'native',
  'control',
  'treatment',
  'sham',
  'confirm-control',
  'confirm-treatment',
] as const;
export type AttemptRole = (typeof ATTEMPT_ROLES)[number];

/** Protocol §7: an attempt-level failure stops the case at the stage that attempt's role was meant to pass. */
export const ROLE_STAGE: Record<AttemptRole, FunnelStage> = {
  native: 'reached',
  control: 'control-valid',
  treatment: 'intervention-verified',
  sham: 'evaluated',
  'confirm-control': 'evaluated',
  'confirm-treatment': 'evaluated',
};

type Info =
  | { scope: 'case'; stage: Exclude<FunnelStage, 'requested' | 'confirmed'>; disposition: 'inconclusive' | 'inapplicable'; condition: string; remedy: string }
  | { scope: 'attempt' | 'job'; disposition: 'inconclusive'; condition: string; remedy: string };

export const FAILURE_CODES = {
  // Case scope: supported envelope (protocol §2).
  MANIFEST_INVALID: { scope: 'case', stage: 'supported', disposition: 'inconclusive',
    condition: 'The manifest validates against the manifest schema and declares at least one named assertion.',
    remedy: 'Run `outoforder test validate` and fix the reported field.' },
  UNSUPPORTED_FAMILY: { scope: 'case', stage: 'supported', disposition: 'inconclusive',
    condition: 'The schedule family is read-pair-reorder.',
    remedy: 'Protocol version 1 supports only read-pair-reorder; remove the case or wait for a protocol that supports its family.' },
  UNSUPPORTED_OPERATION: { scope: 'case', stage: 'supported', disposition: 'inconclusive',
    condition: 'Exactly two operations are declared and both use GET or HEAD.',
    remedy: 'Declare exactly the two reads that race. Write operations are out of scope in version 1.' },
  TARGET_NOT_AUTHORIZED: { scope: 'case', stage: 'supported', disposition: 'inconclusive',
    condition: 'The target origin is loopback and authorized by the developer outside the repository.',
    remedy: 'Run the fixture on 127.0.0.1 or localhost and grant it locally; never point a case at a shared or remote host.' },
  UNSUPPORTED_RUNNER: { scope: 'case', stage: 'supported', disposition: 'inconclusive',
    condition: 'Playwright Test with Chromium in the adapter’s published version range.',
    remedy: 'Run `outoforder test doctor` and install a supported @playwright/test version and Chromium.' },
  // Case scope: reach and controls.
  TEST_NOT_FOUND: { scope: 'case', stage: 'reached', disposition: 'inconclusive',
    condition: 'The declared file and title select exactly one test.',
    remedy: 'Check test.file and test.title in the manifest against `npx playwright test --list`.' },
  TEST_SELECTION_AMBIGUOUS: { scope: 'case', stage: 'reached', disposition: 'inconclusive',
    condition: 'The declared file and title select exactly one test.',
    remedy: 'Make test.title unique, or set test.project to pick a single project.' },
  NATIVE_FAILED: { scope: 'case', stage: 'reached', disposition: 'inconclusive',
    condition: 'The test passes uninstrumented.',
    remedy: 'Fix the test or the fixture so that `npx playwright test` passes before evaluating it.' },
  CONTROL_FAILED: { scope: 'case', stage: 'control-valid', disposition: 'inconclusive',
    condition: 'Every valid forward control passes every named assertion.',
    remedy: 'The forward order already breaks the assertion, so ordering cannot be blamed. Inspect the failed control’s evidence; the assertion or fixture may be unstable.' },
  EARLIER_CANCELLED_BY_APP: { scope: 'case', stage: 'control-valid', disposition: 'inapplicable',
    condition: 'The application keeps the earlier read alive until it is delivered.',
    remedy: 'The application cancels the earlier read, so reversal cannot happen. Declare a cancellation contract if that behaviour should be tested.' },
  // Attempt scope: validity checks (protocol §5), in check order.
  FIXTURE_RESET_FAILED: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'The fixture reset command exits 0.',
    remedy: 'Run the manifest’s fixture.reset command by hand and fix it.' },
  FIXTURE_NOT_READY: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'The fixture ready command exits 0 after reset.',
    remedy: 'Check that the app and its seed data are up; increase the ready check’s own wait if startup is slow.' },
  FIXTURE_DRIFT: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'The fixture revision matches the case’s first attempt and any declared revision.',
    remedy: 'Something changed the app build or seed data mid-job. Pin the build and rerun the whole case.' },
  SESSION_EXPIRED: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'No navigation reaches the declared login path once the first declared read has been issued.',
    remedy: 'Refresh the local session for the synthetic user and rerun.' },
  ATTEMPT_TIMEOUT: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'The runner finishes within timing.attemptDeadlineMs.',
    remedy: 'A runner timeout is not an application hang. Check whether the test waits for the earlier result before triggering the later read, or raise the deadline.' },
  WORKER_CRASHED: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'The runner process exits normally.',
    remedy: 'Check the runner’s stderr in the attempt evidence; rerun after fixing the crash.' },
  EVENT_LOG_INVALID: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'The event log parses, has one start and one end event, and its sequence numbers run 0, 1, 2, … without gaps.',
    remedy: 'The evidence is missing or corrupt. Check adapter and runner versions with `outoforder test doctor`.' },
  OPERATION_NOT_OBSERVED: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'Each declared operation is matched by exactly one request.',
    remedy: 'No request matched a declared operation. Check its method, path and query against the app’s real traffic.' },
  OPERATION_AMBIGUOUS: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'Each declared operation is matched by exactly one request.',
    remedy: 'More than one request matched one operation, for example a retry or a poll. Add a business discriminator (query value) to the operation.' },
  LOST_RESPONSE: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'Every held response is released and delivered, and no matched request fails.',
    remedy: 'A matched response never reached the page. Check the server log and the attempt’s request-failed events.' },
  NO_OVERLAP: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'The later read is issued before the earlier read is delivered.',
    remedy: 'The two reads did not overlap. The test may wait for the first result before triggering the second; trigger the second while the first is pending.' },
  NOOP_TREATMENT: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'In a reverse attempt, the later read is released and delivered before the earlier read.',
    remedy: 'The reversal was not applied, so the attempt proves nothing. Check adapter version and routing conflicts in the test.' },
  SCHEDULE_NOT_APPLIED: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'In a forward or sham attempt, the earlier read is released and delivered before the later read.',
    remedy: 'The forward order was not applied. Check adapter version and routing conflicts in the test.' },
  LATER_NOT_RENDERED: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'When a render signal is declared, it is observed before the earlier read is released in a reverse attempt.',
    remedy: 'The app had not shown the later result before the earlier one arrived. Raise timing.releaseGapMs or fix the render signal.' },
  ASSERTION_NOT_REPORTED: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'Every declared assertion is reported as passed or failed by the runner.',
    remedy: 'Wrap each declared check in test.step(\'ooo:assert:<id>\', …) and make sure the test reaches it.' },
  FIXTURE_CLEANUP_FAILED: { scope: 'attempt', disposition: 'inconclusive',
    condition: 'The fixture cleanup command exits 0.',
    remedy: 'The fixture is quarantined. Run fixture.cleanup and fixture.reset by hand before the next job.' },
  // Job scope.
  JOB_CANCELLED: { scope: 'job', disposition: 'inconclusive',
    condition: 'The job runs to completion.',
    remedy: 'The job was cancelled; a cancelled job never means no bug. Rerun it.' },
  JOB_INTERRUPTED: { scope: 'job', disposition: 'inconclusive',
    condition: 'The job runs to completion without the coordinator stopping.',
    remedy: 'The coordinator stopped mid-job. The fixture is quarantined; reset it and rerun.' },
  PROTOCOL_INCOMPLETE: { scope: 'job', disposition: 'inconclusive',
    condition: 'The record holds every attempt the protocol requires, for this job, case and plan, in the required order.',
    remedy: 'The coordinator did not follow the protocol. This is an OutOfOrder bug, not an app finding; report it with the job ID.' },
  JOB_DEADLINE_EXCEEDED: { scope: 'job', disposition: 'inconclusive',
    condition: 'The job finishes within its deadline.',
    remedy: 'Raise the job deadline or reduce per-attempt time; nothing after the deadline was graded.' },
} as const satisfies Record<string, Info>;

export type FailureCode = keyof typeof FAILURE_CODES;
export const FAILURE_CODE_IDS = Object.keys(FAILURE_CODES) as [FailureCode, ...FailureCode[]];

/**
 * The funnel stage a case did not pass when it stopped with `code`.
 * Attempt codes need the failing attempt's role; job codes need the first stage the job had not passed.
 */
export function stageFor(code: FailureCode, at?: { role?: AttemptRole; pending?: FunnelStage }): FunnelStage {
  const info: Info = FAILURE_CODES[code];
  if (info.scope === 'case') return info.stage;
  if (info.scope === 'attempt') {
    if (!at?.role) throw new Error(`${code} is an attempt-level code and needs the failing attempt's role`);
    return ROLE_STAGE[at.role];
  }
  if (!at?.pending) throw new Error(`${code} is a job-level code and needs the stage the job had not yet passed`);
  return at.pending;
}
