import { createHash } from 'node:crypto';
import { assignRequestIdentities } from '../detect/requestIdentity.js';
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

function locator(data: Record<string, unknown>) {
  if ('dataId' in data) return 'button[data-id="' + id(data.dataId).slice(1) + '"]:visible';
  if ('dialogClass' in data) return '[role=dialog]:visible .' + id(data.dialogClass).slice(1) + ':visible';
  if ('class' in data) return '.' + id(data.class).slice(1) + ':visible';
  return id(data.id);
}

function text(value: unknown) {
  check(typeof value === 'string' && /^[\x20-\x7e]{1,100}$/.test(value) && value.trim(), 'Invalid fixture text');
  return value;
}

// Playwright text="..." is an exact, whitespace-normalized match; quotes and backslashes would end the string early.
function textLocator(value: unknown) {
  const exact = text(value);
  check(!/["\\]/.test(exact), 'Expected result text cannot contain quotes or backslashes');
  return 'text="' + exact + '" >> visible=true';
}

export function parseGuided(pageUrl: string, raw: string) {
  check(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[A-Za-z0-9_/-]*(?:#\/[a-zA-Z0-9_/-]+(?:\?id=[a-zA-Z0-9_-]+)?)?$/.test(pageUrl) &&
    new URL(pageUrl).href === pageUrl, 'Guided QA requires a canonical loopback fixture URL with port');
  check(Buffer.byteLength(raw) <= 8192, 'Guided file too large');
  const parsed: unknown = JSON.parse(raw);
  const paired = !!parsed && typeof parsed === 'object' && 'previousText' in parsed;
  // Opt-in contract: the fixture's search input lives in a same-origin GET form. See runner for the exact limits.
  const searchForm = !!parsed && typeof parsed === 'object' && 'readOnlySearchForm' in parsed;
  const reviewed = !!parsed && typeof parsed === 'object' && 'reviewed' in parsed;
  const spec = record(parsed, [...(reviewed ? ['reviewed'] : []), ...(paired ? ['steps','expect','previousText'] : ['steps','expect']), ...(searchForm ? ['readOnlySearchForm'] : [])]);
  check(!reviewed || spec.reviewed === true, 'Review attestation must be true when present');
  check(!searchForm || spec.readOnlySearchForm === true, 'readOnlySearchForm must be true when present');
  const visibleOnly = !!spec.expect && typeof spec.expect === 'object' && 'visibleOnly' in spec.expect;
  check(!visibleOnly || !paired, 'Paired outcomes require GET evidence');
  check(Array.isArray(spec.steps) && spec.steps.length >= (visibleOnly ? 0 : 1) && spec.steps.length <= 8, 'Expected 1–8 steps');
  const steps: JourneyStep[] = spec.steps.map((item: unknown, i) => {
    const input = !!item && typeof item === 'object' && 'action' in item && item.action === 'input';
    const key = item && typeof item === 'object' && 'dataId' in item ? 'dataId'
      : item && typeof item === 'object' && 'class' in item ? 'class' : 'id';
    const step = record(item, input ? ['action',key,'value'] : ['action',key]);
    check(input || step.action === 'click', 'Only click and input supported');
    return {action: input ? 'input' : 'click', selector: locator(step), actionId: 'guided-'+String(i),
      httpMethod: 'GET', ...(input ? {value: text(step.value)} : {})};
  });
  const key = spec.expect && typeof spec.expect === 'object' ? ('dialogClass' in spec.expect ? 'dialogClass' : 'class' in spec.expect ? 'class' : 'id') : 'id';
  // No id or class declared: find the result by its exact visible text (it must match exactly one visible element).
  const byText = !!spec.expect && typeof spec.expect === 'object' && !['id','class','dialogClass'].some(k => k in (spec.expect as object));
  const additional = !!spec.expect && typeof spec.expect === 'object' && 'alsoText' in spec.expect;
  check(!additional || !paired, 'Paired checks require a single output');
  const failing = !!spec.expect && typeof spec.expect === 'object' && 'failureNotText' in spec.expect;
  check(!failing || (!visibleOnly && !paired), 'failureNotText needs a final-step GET and no paired check');
  const expect = record(spec.expect, [visibleOnly ? 'visibleOnly' : 'path', ...(byText ? [] : [key]), 'text', ...(additional ? ['alsoText'] : []), ...(failing ? ['failureNotText'] : [])]);
  check(!visibleOnly || expect.visibleOnly === true, 'Visible-only checks require explicit opt-in');
  const path = visibleOnly ? '' : expect.path;
  check(typeof path === 'string' && (visibleOnly || /^\/[A-Za-z0-9_-][A-Za-z0-9_/-]{0,127}$/.test(path)),
    'Expected local GET path');
  if (paired) {
    const prior = steps.at(-2);
    const final = steps.at(-1);
    check(prior?.action === 'input' && final?.action === 'input' && prior.selector === final.selector &&
      prior.value !== final.value && spec.previousText !== expect.text, 'Expected distinct consecutive inputs and outputs');
  }
  const journey: Journey = {id:'guided-qa', name:'Developer-supplied baseline', pageUrl,
    steps, template:'failure', priority:1};
  return {journey, ...(reviewed ? {reviewed:true} : {}), outcome:{...(paired ? {previousText:text(spec.previousText)} : {}),path,
    ...(visibleOnly ? {visibleOnly:true} : {}),
    ...(additional ? {also:{selector:textLocator(expect.alsoText),text:text(expect.alsoText)}} : {}),
    // After the final GET is made to fail, this text (e.g. an empty-state message) must not be shown.
    ...(failing ? {failureNotText:text(expect.failureNotText)} : {}),
    selector:byText ? textLocator(expect.text) : locator(expect), text:text(expect.text),
    ...(searchForm ? {readOnlySearchForm:true} : {})}};
}

export function guidedEvidence(run: Pick<RunResult,'execution'|'screenshotPath'|'requestTimeline'>, plan: ReturnType<typeof parseGuided>) {
  const meta = run.execution;
  const index = plan.journey.steps.length - 1;
  const events = run.requestTimeline.filter(e => e.method === 'GET' && e.stepIndex === index && e.index >= Number(meta?.diagnostics?.targetStart) &&
    new URL(e.url).origin === new URL(plan.journey.pageUrl).origin && new URL(e.url).pathname === plan.outcome.path);
  const event = events[0];
  const matched = events.length === 1 && event?.stepIndex === index && event.completed &&
    event.status !== undefined && event.status >= 200 && event.status < 300 &&
    event.index >= Number(meta?.diagnostics?.targetStart);
  const visible = plan.outcome.visibleOnly === true;
  const detail = meta?.diagnostics?.diagnostic;
  const reason = !meta?.replayCompleted || meta.status !== 'ok' ? 'replay-failed'
    : !visible && !matched ? 'request-missing-or-ambiguous'
    : meta.diagnostics?.matchedText !== true && (visible || meta.diagnostics?.changed !== true) ? 'outcome-not-observed'
    : plan.outcome.also && meta.diagnostics.matchedAdditional !== true ? 'outcome-not-observed'
    : index >= 0 && meta.diagnostics.changed !== true ? 'outcome-not-observed' : 'observed';
  return {reason, matchedText:meta?.diagnostics?.matchedText, matchedAdditional:meta?.diagnostics?.matchedAdditional,
    diagnostic:meta?.failureReason?.includes('Outcome already present') ? 'expected-text-already-present'
      : meta?.failureReason?.includes('Ambiguous initial result') ? 'ambiguous-initial-result'
      : meta?.failureReason?.includes('strict mode violation') ? 'ambiguous-control'
      : meta?.failureReason?.includes('waitForLoadState') ? 'page-did-not-settle'
      : meta?.failureReason?.includes('waitFor: Timeout') ? 'control-not-visible'
      : meta?.failureReason?.includes('Page redirected') ? 'page-redirected-check-session'
      : meta?.failureReason?.includes('Page load failed') ? 'page-load-failed'
      : typeof detail === 'string' ? detail : undefined,
    previousObserved:meta?.diagnostics?.previousObserved,
    blockedMutation:!!meta?.diagnostics?.blockedUnauthorizedMutation, replay: meta?.replayCompleted === true, step: meta?.diagnostics?.step,
    status: meta?.status, requestStatus:event?.status, requestStep:event?.stepIndex,
    changed:meta?.diagnostics?.changed === true, screenshot: run.screenshotPath, requestCount:events.length};
}

/** Only explicitly paired inputs may use the latest-query binding. */
export function queryPair(plan: ReturnType<typeof parseGuided>, parameter: string, epoch?:number) {
  const steps = plan.journey.steps;
  const first = steps.at(-2)?.value;
  const last = steps.at(-1)?.value;
  check(plan.outcome.previousText && first && last && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(parameter),
    'Latest-query requires a query parameter and paired input/output declarations');
  return {parameter,epoch,firstStep:steps.length-2,path:plan.outcome.path,values:[first,last] as [string,string]};
}

export function pairEvidence(run: RunResult, pair:ReturnType<typeof queryPair>) {
  const events = run.requestTimeline.filter(e=>e.stepIndex!==undefined && e.stepIndex>=pair.firstStep);
  const [first,last] = events;
  const diagnostics = run.execution?.diagnostics;
  const matched = events.length===2 && events.every((e,i)=>{
    const url = new URL(e.url);
    const values = url.searchParams.getAll(pair.parameter);
    return e.method==='GET' && e.stepIndex===pair.firstStep+i && url.pathname===pair.path &&
      values.length===1 && values[0]===pair.values[i] && e.completed && e.status===200;
  });
  const overlap = !!first && !!last && first.sentAt<=last.sentAt &&
    last.sentAt<first.deliveredAt && last.sentAt<last.deliveredAt;
  const order = first && last && first.deliveredAt!==last.deliveredAt ?
    first.deliveredAt<last.deliveredAt?'forward':'reverse':'unknown';
  const rendered = diagnostics?.latestInput!==true ? 'unknown' :
    diagnostics.changed===true?'latest':diagnostics.previousVisible===true?'earlier':'unknown';
  const valid = matched && overlap && rendered!=='unknown' &&
    (run.perturbation.kind==='none' ? order==='forward' && rendered==='latest' : order==='reverse' && diagnostics?.latestBeforeEarlier===true);
  const identities = assignRequestIdentities(run.requestTimeline).map(id=>
    createHash('sha256').update(id.key).digest('hex').slice(0,20));
  return {valid,matched,overlap,order,rendered,identities,
    intermediate:typeof diagnostics?.intermediate==='string'?diagnostics.intermediate:undefined,
    latestBeforeEarlier:diagnostics?.latestBeforeEarlier===true,
    events:events.map(({stepIndex,sentAt,deliveredAt,status,index})=>({index,stepIndex,sentAt,deliveredAt,status}))};
}
