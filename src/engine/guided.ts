import type { Journey, JourneyStep, RunResult } from '../contracts.js';
import { isDestructive } from './scope.js';

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function record(value: unknown, keys: string[]): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)),
  'Invalid or unsupported guided fields');
  return value as Record<string, unknown>;
}

function id(value: unknown) {
  check(typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value) &&
    !isDestructive(value), 'Expected a safe element ID');
  return '#' + value;
}

function text(value: unknown) {
  check(typeof value === 'string' && /^[\x20-\x7e]{1,100}$/.test(value) && value.trim(), 'Invalid fixture text');
  return value;
}

export function parseGuided(pageUrl: string, raw: string) {
  check(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[A-Za-z0-9_/-]*$/.test(pageUrl) &&
    new URL(pageUrl).href === pageUrl, 'Guided QA requires a canonical loopback fixture URL with port');
  check(Buffer.byteLength(raw) <= 8192, 'Guided file too large');
  const spec = record(JSON.parse(raw), ['steps','expect']);
  check(Array.isArray(spec.steps) && spec.steps.length >= 1 && spec.steps.length <= 8, 'Expected 1–8 steps');
  const steps: JourneyStep[] = spec.steps.map((item: unknown, i) => {
    const input = !!item && typeof item === 'object' && 'action' in item && item.action === 'input';
    const step = record(item, input ? ['action','id','value'] : ['action','id']);
    check(input || step.action === 'click', 'Only click and input supported');
    return {action: input ? 'input' : 'click', selector: id(step.id), actionId: 'guided-'+String(i),
      httpMethod: 'GET', ...(input ? {value: text(step.value)} : {})};
  });
  const expect = record(spec.expect, ['path','id','text']);
  check(typeof expect.path === 'string' && /^\/[A-Za-z0-9_-][A-Za-z0-9_/-]{0,127}$/.test(expect.path),
    'Expected local GET path');
  const journey: Journey = {id:'guided-qa', name:'Developer-supplied baseline', pageUrl,
    steps, template:'failure', priority:1};
  return {journey, outcome:{path:expect.path, selector:id(expect.id), text:text(expect.text)}};
}

export function guidedEvidence(run: Pick<RunResult,'execution'|'screenshotPath'|'requestTimeline'>, plan: ReturnType<typeof parseGuided>) {
  const meta = run.execution;
  const index = plan.journey.steps.length - 1;
  const events = run.requestTimeline.filter(e => e.method === 'GET' &&
    e.url === new URL(plan.outcome.path, plan.journey.pageUrl).href);
  const event = events[0];
  const matched = events.length === 1 && event?.stepIndex === index && event.completed &&
    event.status !== undefined && event.status >= 200 && event.status < 300 &&
    event.index >= Number(meta?.diagnostics?.targetStart);
  const reason = !meta?.replayCompleted || meta.status !== 'ok' ? 'replay-failed'
    : !matched ? 'request-missing-or-ambiguous'
    : meta.diagnostics?.changed !== true ? 'outcome-not-observed' : 'observed';
  return {reason, replay: meta?.replayCompleted === true, step: meta?.diagnostics?.step,
    status: meta?.status, requestStatus:event?.status, requestStep:event?.stepIndex,
    changed:meta?.diagnostics?.changed === true, screenshot: run.screenshotPath, requestCount:events.length};
}
