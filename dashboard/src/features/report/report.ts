type Fields = Record<string, unknown>;
type Reader<T> = (value: unknown, path: string) => T;
import { proposals } from './proposals.ts';
import { scoreSeverity, severities } from './severity.ts';
export { severities, scoreSeverity } from './severity.ts';

function invalid(path: string, expected: string): never {
  throw new Error(`${path}: expected ${expected}.`);
}

function object(value: unknown, path: string): Fields {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'an object');
  return value as Fields;
}

function string(value: unknown, path: string) {
  if (typeof value !== 'string') invalid(path, 'text');
  return value;
}

function requiredText(value: unknown, path: string) {
  const result = string(value, path);
  if (!result.trim()) invalid(path, 'non-empty text');
  return result;
}

function measure(value: unknown, path: string) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid(path, 'a nonnegative number');
  return value;
}

function count(value: unknown, path: string) {
  const result = measure(value, path);
  if (!Number.isSafeInteger(result)) invalid(path, 'a nonnegative integer');
  return result;
}

function boolean(value: unknown, path: string) {
  if (typeof value !== 'boolean') invalid(path, 'true or false');
  return value;
}

function choice<const T extends readonly string[]>(...allowed: T): Reader<T[number]> {
  return (value, path) => {
    if (typeof value !== 'string' || !allowed.includes(value)) invalid(path, allowed.join(', '));
    return value;
  };
}

function list<T>(item: Reader<T>): Reader<T[]> {
  return (value, path) => {
    if (!Array.isArray(value)) invalid(path, 'an array');
    return value.map((entry, index) => item(entry, `${path}[${index}]`));
  };
}

function field<T>(source: Fields, key: string, path: string, read: Reader<T>): T | undefined {
  return source[key] === undefined ? undefined : read(source[key], `${path}.${key}`);
}

function httpUrl(value: unknown, path: string) {
  const result = requiredText(value, path);
  try {
    const url = new URL(result);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return result;
  } catch {
    // Report the same validation error for invalid URLs and unsupported protocols.
  }
  invalid(path, 'an HTTP(S) URL without credentials');
}

function timestamp(value: unknown, path: string) {
  const result = requiredText(value, path);
  if (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(result) || !Number.isFinite(Date.parse(result))) {
    invalid(path, 'an ISO timestamp with a time zone');
  }
  return result;
}

const failureMode = choice('500', 'abort', 'timeout', 'malformed');

function journey(value: unknown, path: string) {
  const input = object(value, path);
  return {
    name: field(input, 'name', path, requiredText),
    pageUrl: field(input, 'pageUrl', path, httpUrl),
    template: field(input, 'template', path, string),
    steps: field(input, 'steps', path, list((entry, entryPath) => {
      const step = object(entry, entryPath);
      return {
        action: choice('goto', 'input', 'click', 'wait', 'navigate')(step.action, `${entryPath}.action`),
        label: field(step, 'label', entryPath, string),
        selector: field(step, 'selector', entryPath, string),
        value: field(step, 'value', entryPath, string),
        url: field(step, 'url', entryPath, string),
        delayMs: field(step, 'delayMs', entryPath, measure),
        httpMethod: field(step, 'httpMethod', entryPath, string),
        mutationSemantics: field(step, 'mutationSemantics', entryPath, string),
      };
    })),
  };
}

function perturbation(value: unknown, path: string) {
  const input = object(value, path);
  const kind = choice('none', 'reorder', 'fail', 'duplicate', 'hang', 'navigate-away')(input.kind, `${path}.kind`);
  const request = () => ({
    requestIndex: count(input.requestIndex, `${path}.requestIndex`),
    requestIdentityKey: field(input, 'requestIdentityKey', path, requiredText),
  });
  switch (kind) {
    case 'reorder': return {
      kind,
      deliveryOrder: list(count)(input.deliveryOrder, `${path}.deliveryOrder`),
      deliveryIdentities: field(input, 'deliveryIdentities', path, list(requiredText)),
    };
    case 'fail': return { kind, ...request(), mode: failureMode(input.mode, `${path}.mode`) };
    case 'duplicate': return {
      kind,
      stepIndex: count(input.stepIndex, `${path}.stepIndex`),
      delayMs: field(input, 'delayMs', path, measure),
    };
    case 'hang': return { kind, ...request(), probeTimeoutMs: field(input, 'probeTimeoutMs', path, measure) };
    case 'navigate-away': return {
      kind, ...request(),
      navigateToUrl: requiredText(input.navigateToUrl, `${path}.navigateToUrl`),
      releaseAfterMs: field(input, 'releaseAfterMs', path, measure),
    };
    case 'none': return { kind };
  }
}

const requestEvents = list((value, path) => {
  const input = object(value, path);
  const identity = field(input, 'identity', path, object);
  return {
    index: count(input.index, `${path}.index`),
    method: requiredText(input.method, `${path}.method`),
    url: requiredText(input.url, `${path}.url`),
    sentAt: field(input, 'sentAt', path, measure),
    deliveredAt: field(input, 'deliveredAt', path, measure),
    stepIndex: field(input, 'stepIndex', path, count),
    status: field(input, 'status', path, count),
    failedMode: field(input, 'failedMode', path, failureMode),
    completed: field(input, 'completed', path, boolean),
    identityKey: identity && requiredText(identity.key, `${path}.identity.key`),
    occurrence: identity && field(identity, 'occurrence', `${path}.identity`, count),
  };
});

function finding(value: unknown, path: string) {
  const input = object(value, path);
  const verdict = field(input, 'verdict', path, choice('CONFIRMED', 'SUSPECTED', 'PASS', 'INCONCLUSIVE'));
  const rules = field(input, 'violatedInvariants', path, list(requiredText)) ?? [];
  field(input, 'severity', path, choice(...severities));
  const classification = verdict === 'CONFIRMED' && rules.length ? 'confirmed' :
    verdict === 'SUSPECTED' ? 'suspected' : 'unclassified';
  const evidence = field(input, 'evidence', path, object);
  const screenshots = field(input, 'screenshots', path, object);
  return {
    id: requiredText(input.id, `${path}.id`),
    type: requiredText(input.type, `${path}.type`),
    summary: requiredText(input.summary, `${path}.summary`),
    classification,
    severity: scoreSeverity(classification, rules),
    rules,
    journey: field(input, 'journey', path, journey),
    perturbation: field(input, 'failingOrder', path, perturbation),
    reproductions: field(input, 'reproductions', path, (value, entryPath) => {
      const entry = object(value, entryPath);
      const passed = count(entry.passed, `${entryPath}.passed`);
      const total = count(entry.total, `${entryPath}.total`);
      if (passed > total) invalid(entryPath, 'passed count at most total');
      return { passed, total };
    }),
    diffs: evidence && field(evidence, 'diff', `${path}.evidence`, list((value, entryPath) => {
      const entry = object(value, entryPath);
      return {
        field: requiredText(entry.field, `${entryPath}.field`),
        baseline: string(entry.baseline, `${entryPath}.baseline`),
        failing: string(entry.perturbed, `${entryPath}.perturbed`),
      };
    })),
    baselineRequests: field(input, 'baselineTimeline', path, requestEvents),
    failingRequests: field(input, 'requestTimeline', path, requestEvents),
    consoleErrors: field(input, 'consoleErrors', path, list(string)),
    screenshots: screenshots && {
      baseline: field(screenshots, 'baseline', `${path}.screenshots`, string) || undefined,
      failing: field(screenshots, 'failing', `${path}.screenshots`, string) || undefined,
    },
    pageErrors: field(input, 'pageErrors', path, list(string)),
  };
}

export type Finding = ReturnType<typeof finding>;

const dispositions = ['not-started', 'unsafe', 'baseline-unusable', 'no-correctness-checks', 'evaluated', 'partial'] as const;

/** Engine coverage is additive; reports that omit it are summarized as unknown, never as complete. */
function coverage(value: unknown, path: string) {
  const input = object(value, path);
  const journeys = list((entry, entryPath) => {
    const item = object(entry, entryPath);
    return {
      journeyId: requiredText(item.journeyId, `${entryPath}.journeyId`),
      disposition: choice(...dispositions)(item.disposition, `${entryPath}.disposition`),
      eligibilityIssue: field(item, 'eligibilityIssue', entryPath, choice('nonrecurring-request', 'no-request-pair')),
      baselineIssue: field(item, 'baselineIssue', entryPath, choice('execution-failed', 'unstable-state', 'invalid-timing')),
      ineligible: field(item, 'ineligiblePerturbations', entryPath, count),
      invalid: field(item, 'invalidPerturbations', entryPath, count) ?? 0,
      trials: field(item, 'executions', entryPath, (v,p) => field(object(v,p), 'perturbation', p, count)),
      baselineChecks: (field(item, 'passedBaselineChecks', entryPath, count) ?? 0) +
        (field(item, 'confirmedBaselineViolations', entryPath, count) ?? 0),
      unresolved: field(item, 'unresolvedConfirmations', entryPath, count) ?? 0,
      stop: field(item, 'stop', entryPath, choice('deadline', 'cancelled', 'unsafe-overlap', 'budget')),
      cutoffSkipped: field(item, 'cutoffSkipped', entryPath, count) ?? 0,
      budgetSkipped: field(item, 'budgetSkipped', entryPath, count) ?? 0,
      unappliedPerturbations: field(item, 'unappliedPerturbations', entryPath, count) ?? 0,
      comparisonInconclusive: field(item, 'comparisonInconclusive', entryPath, count) ?? 0,
      completedComparisons: field(item, 'completedComparisons', entryPath, count),
    };
  })(input.journeys, `${path}.journeys`);
  const excluded = field(input, 'excludedActions', path, object);
  return {
    journeys,
    excludedActions: excluded
      ? (field(excluded, 'failed-probe', `${path}.excludedActions`, count) ?? 0) +
        (field(excluded, 'invalid-action', `${path}.excludedActions`, count) ?? 0)
      : 0,
  };
}

export type CoverageSummary =
  | { known: false }
  | { known: true; journeys: number; evaluated: number; incomplete: number; unevaluated: number; skipped: number; excludedActions: number };

function outcome(row: ReturnType<typeof coverage>['journeys'][number]) {
  switch (row.disposition) {
    case 'baseline-unusable': return 'Unusable baseline';
    case 'partial': return 'Partial / inconclusive';
    case 'evaluated': return 'Evaluated';
    case 'not-started': return 'Not started';
    case 'unsafe': return 'Blocked by safety policy';
    case 'no-correctness-checks':
      return row.trials || row.invalid || row.unresolved || row.unappliedPerturbations || row.comparisonInconclusive ||
        row.stop || row.cutoffSkipped || row.budgetSkipped ? 'Inconclusive' : 'Unsupported';
  }
}

export function summarizeCoverage(value: ReturnType<typeof coverage> | undefined): CoverageSummary {
  if (!value) return { known: false };
  const evaluated = value.journeys.filter(item => item.disposition === 'evaluated').length;
  const incomplete = value.journeys.filter(item => item.disposition === 'partial').length;
  return {
    known: true,
    journeys: value.journeys.length,
    evaluated,
    incomplete,
    unevaluated: value.journeys.length - evaluated - incomplete,
    skipped: value.journeys.reduce((sum, item) => sum + item.cutoffSkipped + item.budgetSkipped + item.unappliedPerturbations, 0),
    excludedActions: value.excludedActions,
  };
}

function workflowSummary(value: unknown, path: string) {
  const data = object(value, path);
  const source = choice('automatic', 'developer-supplied')(data.source, path);
  const discovered = count(data.discovered, path);
  const attempted = count(data.attempted, path);
  const replays = count(data.replays, path);
  const observed = count(data.observed, path);
  if (source === 'automatic') {
    if (observed || data.evaluation !== 'inconclusive' || data.reason !== 'no-declared-outcome') invalid(path, 'automatic workflow diagnostics');
    return { source, reliability:undefined, shots:[] as string[], message: `Automatic · ${discovered} interactions discovered · ${attempted} journeys attempted · ${replays} baseline replays completed. Workflow evaluation inconclusive. No explicit outcome supplied.` };
  }
  const assertion = field(data,'assertion',path,(value,p)=>{
    const spec = object(value,p);
    const kind = choice('get','page','transition')(spec.kind,p);
    if (kind !== 'get' && (spec.path !== undefined || data.reliability !== undefined)) invalid(p,'functional-only evidence');
    return {kind, reviewed:field(spec,'reviewed',p,boolean), expected:requiredText(spec.expected,p), also:field(spec,'also',p,requiredText),
      path:kind === 'get' ? requiredText(spec.path,p) : undefined};
  });
  const checks = list((entry,p) => {
    const check = object(entry,p);
    const reason = choice('observed','replay-failed','request-missing-or-ambiguous','outcome-not-observed')(check.reason,p);
    const replay = boolean(check.replay,p);
    if (reason === 'observed') {
      if (!replay || check.status !== 'ok' || check.blockedMutation === true ||
          (assertion && (check.matchedText !== true || (assertion.also && check.matchedAdditional !== true))))
        invalid(p,'successful baseline evidence');
      if (assertion?.kind === 'page') {
        if (check.changed !== false || check.step !== undefined) invalid(p,'page observation');
      } else if (check.changed !== true || !count(check.step,p)) invalid(p,'changed outcome');
      if ((!assertion || assertion.kind === 'get') && (check.requestCount !== 1 ||
          count(check.requestStatus,p) < 200 || count(check.requestStatus,p) >= 300 ||
          count(check.requestStep,p) + 1 !== check.step)) invalid(p,'successful baseline evidence');
    }
    return {reason, replay, step:field(check,'step',p,count),
      previous:field(check,'previousObserved',p,boolean),
      blocked:field(check,'blockedMutation',p,boolean), screenshot:field(check,'screenshot',p,string)};

  })(data.checks,path);
  const last = checks.at(-1);
  if (data.evaluation !== (observed === 3 ? 'completed' : 'inconclusive') || !last || discovered || checks.length !== attempted || attempted > 3 ||
      checks.filter(c=>c.replay).length !== replays || last.reason !== data.reason ||
      checks.filter(c=>c.reason === 'observed').length !== observed) invalid(path,'consistent guided evidence');
  const result = observed === 3 ? 'Evaluation completed' :
    `Evaluation inconclusive · ${last.reason.replaceAll('-', ' ')}${last.step ? ' at step '+last.step : ''}`;
  const reliability = field(data,'reliability',path,(value,p)=>{
    const info = object(value,p);
    const mode = choice('abort','reorder')(info.mode,p);
    const status = choice('evaluated','inconclusive')(info.status,p);
    const comparisons = count(info.comparisons,p);
    const trials = list((entry,q)=>{
      const item = object(entry,q);
      return { status:item.status, applied:boolean(item.applied,q), screenshot:string(item.screenshot,q) };
    })(info.trials,p);
    if (status==='evaluated' && (observed!==3 || !comparisons || !trials[0]?.applied)) invalid(p,'applied fault and completed comparison');
    let summary = 'GET abort';
    const intermediate: (string|undefined)[] = [];
    const deliveries: {name:string; earlier:number; latest:number; result:string}[] = [];
    if (mode==='reorder') {
      const expected = requiredText(info.expected,p);
      const previous = requiredText(info.previous,p);
      const epoch = field(info,'clientEpoch',p,count);
      const rows = list((value,q)=>{
        const row=object(value,q);
        const order=choice('forward','reverse','unknown')(row.order,q);
        const rendered=choice('latest','earlier','unknown')(row.rendered,q);
        const valid=boolean(row.valid,q);
        if (order==='reverse') {
          if(valid && row.latestBeforeEarlier!==true) invalid(q,'latest result before older delivery');
          intermediate.push(field(row,'intermediate',q,string));
        }
        const events=list((v,r)=>{
          const event=object(v,r);
          return {start:measure(event.sentAt,r),end:measure(event.deliveredAt,r),status:event.status};
        })(row.events,q);
        const [a,b]=events;
        if(valid && (!a || !b || events.length!==2 || a.status!==200 || b.status!==200 ||
          a.start>b.start || Math.min(a.end,b.end)<=b.start || a.end===b.end ||
          order!==(a.end>b.end?'reverse':'forward') || rendered==='unknown' || row.matched!==true || row.overlap!==true))
          invalid(q,'two completed overlapping GETs with consistent delivery evidence');
        if (valid) deliveries.push({name:order==='reverse'?'Reversed':'Forward',
          earlier:a.end,latest:b.end,result:rendered==='latest'?expected:previous});
        return {order,rendered,valid};
      })(info.observations,p);
      const reversed=rows.filter(r=>r.valid && r.order==='reverse');
      if(status==='evaluated' && (rows.length!==attempted+trials.length ||
        !rows.slice(0,3).every(r=>r.valid && r.order==='forward' && r.rendered==='latest') ||
        !reversed.length || !rows[3]?.valid || rows[3].order!=='reverse')) invalid(p,'forward controls and verified reverse delivery');
      const stale=reversed.filter(r=>r.rendered==='earlier').length;
      summary='Latest-query check · declared latest “'+expected+'” · earlier “'+previous+'” · '+
        (epoch===undefined?'live browser date':'repeatable browser date')+
        ' · verified reversals '+reversed.length+' · earlier result shown '+stale+' times · response order';
    }
    const failureCheck = info.failureCheck === undefined ? undefined : field(info,'failureCheck',p,(v,q)=>{
      if (mode !== 'abort' || status !== 'evaluated' || trials.some(t => !t.applied || t.status !== 'ok'))
        invalid(q,'completed GET abort evaluation');
      const c = object(v,q);
      return {text:field(c,'text',q,string), status:field(c,'status',q,choice('passed','violated'))};
    });
    return {status,comparisons,trials,summary,intermediate,deliveries,ineligible:count(info.ineligible,p),failureCheck};
  });
  const shots = checks.flatMap(c=>c.screenshot?[c.screenshot]:[]);
  reliability?.trials.forEach((trial,i)=>{
    const mid = reliability.intermediate[i];
    if (mid) shots.push(mid);
    shots.push(trial.screenshot);
  });
  const baseline = 'Developer-supplied baseline · '+attempted+' attempted · '+replays+' replays completed · expected behavior observed '+observed+'/3. ';
  const note = last.blocked ? 'A mutation was blocked. ' : last.previous ? 'Previous result observed. ' : '';
  const message = baseline + note + (reliability
    ? (observed===3?'Baseline completed. ':result+'. ')+reliability.summary+' · '+reliability.status+' · '+
      reliability.comparisons+(reliability.comparisons===1?' comparison · ':' comparisons · ')+reliability.trials.filter(t=>t.applied).length+' applied attempts'+
      (reliability.ineligible?' · target ineligible':'')
    : result+'. No fault injection.');
  return {source, message, shots, reliability, assertion, verified:observed===3};
}


function readAccessibility(value: unknown, path: string) {
  const audit = object(value,path);
  const source = choice('axe-core')(audit.source,path);
  const status = choice('completed','inconclusive')(audit.status,path);
  const version = field(audit,'version',path,string);
  if ((status === 'completed' && !version) || (version && !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version))) {
    invalid(path,'axe version');
  }
  const rule = choice('button-name','image-alt','label','link-name','document-title','html-has-lang');
  const rules = list(rule)(audit.rules,path);
  if (!rules.length || new Set(rules).size !== rules.length) invalid(path,'distinct checked rules');
  const incomplete = count(audit.incomplete,path);
  const violations = list((entry,p) => {
    const item = object(entry,p);
    const id = rule(item.id,p);
    const impact = item.impact === null ? null : choice('minor','moderate','serious','critical')(item.impact,p);
    const affected = count(item.count,p);
    const targets = list(requiredText)(item.targets,p);
    if (!rules.includes(id) || !affected || targets.length !== Math.min(affected,20) ||
        targets.some(s=>s.length>240)) invalid(p,'bounded axe targets');
    return {id,impact,count:affected,targets};
  })(audit.violations,path);
  const scope = field(audit,'scope',path,choice('page-load','workflow-final-state')) ?? 'workflow-final-state';
  const ruleList = list(rule);
  const passed = field(audit,'passed',path,ruleList);
  const incompleteRules = field(audit,'incompleteRules',path,ruleList);
  const inapplicable = field(audit,'inapplicable',path,count);
  const reason = field(audit,'reason',path,choice('navigation-failed','page-redirected','not-html','axe-failed'));
  if ((status === 'inconclusive' && violations.length) || incomplete > rules.length ||
      new Set(violations.map(v=>v.id)).size !== violations.length ||
      [passed,incompleteRules].some(ids => ids && (new Set(ids).size !== ids.length || ids.some(id => !rules.includes(id)))) ||
      (incompleteRules && incompleteRules.length !== incomplete) ||
      passed?.some(id => violations.some(v => v.id === id) || incompleteRules?.includes(id))) invalid(path,'consistent axe results');
  return {source,status,version,rules,incomplete,violations,scope,passed,incompleteRules,inapplicable,reason};
}

function readModules(value: unknown, path: string) {
  const modules = object(value,path);
  const status = choice('completed','partial','unsupported','inconclusive','failed','not-requested');
  const read = (name: 'workflow'|'reliability'|'accessibility') => {
    const entry = object(modules[name],`${path}.${name}`);
    return {status:status(entry.status,`${path}.${name}`), reason:field(entry,'reason',`${path}.${name}`,string)?.slice(0,80)};
  };
  return {workflow:read('workflow'), reliability:read('reliability'), accessibility:read('accessibility')};
}

function detection(value: Fields, path: string) {
  const read = list(finding);
  const alias = field(value, 'findings', path, read);
  const confirmed = field(value, 'confirmedFindings', path, read);
  const suspected = field(value, 'suspectedFindings', path, read);
  if (!alias && !confirmed && !suspected) invalid(path, 'a findings array or detection report');
  if (alias && confirmed && JSON.stringify(alias) !== JSON.stringify(confirmed)) {
    invalid(path, 'matching findings and confirmedFindings arrays');
  }
  const budget = field(value, 'budgetReport', path, object);
  const budgetPath = `${path}.budgetReport`;
  const cancelled = budget && field(budget, 'cancelled', budgetPath, boolean);
  const exhausted = budget && field(budget, 'exhausted', budgetPath, boolean);
  const halted = budget && field(budget, 'unsafeOverlapHalted', budgetPath, boolean);
  const stats = field(value, 'stats', path, object);
  const detail = field(value, 'coverage', path, coverage);
  const workflow = field(value, 'workflow', path, workflowSummary);
  const modules = field(value, 'modules', path, readModules);
  if (workflow?.reliability) {
    const check = detail?.journeys[0];
    if (!check || detail?.journeys.length !== 1 || (check.completedComparisons ?? 0) !== workflow.reliability.comparisons ||
        (workflow.reliability.status === 'evaluated' && check.disposition !== 'evaluated')) {
      invalid(path, 'guided reliability matching detector coverage');
    }
  }
  if (workflow?.source === 'developer-supplied' && !workflow.reliability && (alias?.length || confirmed?.length || suspected?.length)) {
    invalid(path, 'guided baseline without detector findings');
  }
  return {
    workflow,
    coverage: summarizeCoverage(detail),
    accessibility: field(value,'accessibility',path,readAccessibility),
    modules,
    outcomes: detail?.journeys.map(row => ({ ...row, label: outcome(row) })),
    findings: [...(confirmed ?? alias ?? []), ...(suspected ?? [])],
    status: !workflow && modules?.workflow.status === 'not-requested' && modules.reliability.status === 'not-requested' ? 'Accessibility only' : workflow?.reliability ? 'Guided reliability · '+workflow.reliability.status : workflow?.source === 'developer-supplied' ? 'Guided baseline' : cancelled ? 'Cancelled' : exhausted || halted ? 'Incomplete' : 'Completion unknown',
    runs: stats && field(stats, 'totalRunsExecuted', `${path}.stats`, count),
    durationMs: stats && field(stats, 'durationMs', `${path}.stats`, measure),
    diagnostics: {
      flaky: field(value, 'flakyFindings', path, list(object))?.length,
      inconclusive: field(value, 'inconclusiveExperiments', path, list(object))?.length,
      unsafe: field(value, 'skippedUnsafeExperiments', path, list(object))?.length,
      reason: budget && field(budget, 'reason', budgetPath, string),
    },
  };
}

function scope(input: Fields, path: string) {
  const target = httpUrl(input.target, `${path}.target`);
  const origin = httpUrl(input.origin, `${path}.origin`);
  if (new URL(target).origin !== origin) invalid(`${path}.origin`, 'the target origin');
  return {
    target, origin,
    method: choice('localhost', 'well-known', 'meta-tag')(input.method, `${path}.method`),
    verifiedAt: timestamp(input.verifiedAt, `${path}.verifiedAt`),
    reason: field(input, 'reason', path, string),
    limits: field(input, 'limits', path, (value, entryPath) => {
      const limits = object(value, entryPath);
      return {
        maxExtraPerSecond: count(limits.maxExtraPerSecond, `${entryPath}.maxExtraPerSecond`),
        maxDuplicatesPerAction: count(limits.maxDuplicatesPerAction, `${entryPath}.maxDuplicatesPerAction`),
        allowDestructive: boolean(limits.allowDestructive, `${entryPath}.allowDestructive`),
      };
    }),
  };
}

function exploration(input: Fields, path: string) {
  const baseUrl = httpUrl(input.baseUrl, `${path}.baseUrl`);
  const actions = list((value, entryPath) => {
    const action = object(value, entryPath);
    boolean(action.async, `${entryPath}.async`);
    return action;
  })(input.actions, `${path}.actions`);
  return {
    baseUrl,
    exploredAt: timestamp(input.exploredAt, `${path}.exploredAt`),
    actions: actions.length,
    asyncActions: actions.filter(action=>action.async).length,
    review: proposals(baseUrl, actions, input.pages),
    discovery: !Array.isArray(input.pages) ? 'unknown' : input.loadedPages === 0 ? 'failed · no page loaded'
      : input.failedPages || input.truncated ? 'partial · page failures or scan limit reached' : 'completed within configured depth',
  };
}

type Artifact =
  | { kind: 'report'; data: ReturnType<typeof detection>; format: 'full' | 'standalone' }
  | { kind: 'scope'; data: ReturnType<typeof scope> }
  | { kind: 'exploration'; data: ReturnType<typeof exploration> };

function artifact(value: unknown, name: string): Artifact {
  if (Array.isArray(value)) {
    return { kind: 'report', format: 'standalone', data: detection({ findings: value }, name) };
  }
  const input = object(value, name);
  if (['findings', 'confirmedFindings', 'suspectedFindings'].some(key => key in input)) {
    return { kind: 'report', format: 'full', data: detection(input, name) };
  }
  if ('id' in input) {
    return { kind: 'report', format: 'standalone', data: detection({ findings: [input] }, name) };
  }
  if ('target' in input) return { kind: 'scope', data: scope(input, name) };
  if ('baseUrl' in input) return { kind: 'exploration', data: exploration(input, name) };
  return invalid(name, 'a finding, findings array, detection report, scope audit or exploration artifact');
}

export function normalizeReport(files: { name: string; value: unknown; characters?: number }[]) {
  if (!files.length) invalid('Import', 'at least one JSON file');
  const sourceCharacters = files.reduce((sum, file) => {
    if (typeof file.characters === 'number' && Number.isFinite(file.characters)) return sum + file.characters;
    try {
      return sum + (JSON.stringify(file.value)?.length ?? 0);
    } catch {
      return sum;
    }
  }, 0);
  let full: (Artifact & { kind: 'report' })['data'] | undefined;
  let standalone: (Artifact & { kind: 'report' })['data'] | undefined;
  let importedScope: ReturnType<typeof scope> | undefined;
  let explored: ReturnType<typeof exploration> | undefined;
  for (const { name, value } of files) {
    const entry = artifact(value, name);
    switch (entry.kind) {
      case 'report':
        if (entry.format === 'full') {
          if (full) invalid(name, 'a single full detection report');
          full = entry.data;
        } else {
          if (standalone) invalid(name, 'a single standalone findings artifact');
          standalone = entry.data;
        }
        break;
      case 'scope':
        if (importedScope) invalid(name, 'a single scope audit');
        importedScope = entry.data;
        break;
      case 'exploration':
        if (explored) invalid(name, 'a single exploration artifact');
        explored = entry.data;
        break;
    }
  }

  if (full && standalone) {
    const confirmed = full.findings.filter(item => item.classification === 'confirmed');
    if (JSON.stringify(standalone.findings) !== JSON.stringify(confirmed)) {
      invalid('Import', 'findings.json that matches the full report’s confirmed findings');
    }
  }
  const detection = full ?? standalone;
  const findings = detection?.findings ?? [];
  const ids = new Set<string>();
  const origins = new Set<string>();
  const journeyUrls = new Set<string>();
  for (const item of findings) {
    if (ids.has(item.id)) invalid('Findings', 'unique finding IDs');
    ids.add(item.id);
    if (item.journey?.pageUrl) {
      journeyUrls.add(item.journey.pageUrl);
      origins.add(new URL(item.journey.pageUrl).origin);
    }
  }
  if (explored) origins.add(new URL(explored.baseUrl).origin);
  const scopeOrigin = importedScope?.origin;
  if ((scopeOrigin && [...origins].some(origin => origin !== scopeOrigin)) ||
      (explored && origins.size > 1)) {
    invalid('Import', 'artifacts from the same origin');
  }

  const confirmed = findings.filter(item => item.classification === 'confirmed');
  const counts = severities.map(severity => confirmed.filter(item => item.severity === severity).length);
  const unscored = confirmed.filter(item => !item.severity).length;
  const severityRank = (item: Finding) => item.severity ? severities.indexOf(item.severity) : severities.length;
  return {
    sources: files.map(file => file.name),
    sourceCharacters,
    target: importedScope?.target ?? explored?.baseUrl ??
      (journeyUrls.size === 1 ? [...journeyUrls][0] : origins.size === 1 ? [...origins][0] : undefined),
    scope: importedScope,
    exploration: explored,
    detection,
    confirmed: confirmed.sort((a, b) => severityRank(a) - severityRank(b)),
    suspected: findings.filter(item => item.classification === 'suspected'),
    unclassified: findings.filter(item => item.classification === 'unclassified'),
    counts,
    unscored,
    assistance: assistance(findings),
  };
}

/** Findings backed by declarative semantic bindings are assisted; the artifacts do not record the scan mode. */
function assistance(findings: readonly Finding[]): ScanAssistance {
  return findings.some(item => item.rules.some(rule => rule.startsWith('input-output-binding:'))) ? 'assisted' : 'unknown';
}

export type Report = ReturnType<typeof normalizeReport> & { images?: Record<string, string> };
export type ScanAssistance = 'assisted' | 'unassisted' | 'unknown';

export async function openReport(files: readonly File[]) {
  const jsonFiles = files.filter(file => /\.json$/i.test(file.name));
  const imageFiles = files.filter(file => /\.png$/i.test(file.name));
  if (jsonFiles.length > 4 || files.length > 44) invalid('Import', 'up to four JSON artifacts and 40 PNG screenshots');
  if (jsonFiles.length + imageFiles.length !== files.length) invalid('Import', 'JSON or PNG files');
  const data = await Promise.all(jsonFiles.map(async file => {
    if (!/\.json$/i.test(file.name)) invalid(file.name, 'a JSON file');
    if (file.size > 20 * 1024 * 1024) invalid(file.name, 'a file no larger than 20 MiB');
    const source = await file.text();
    try {
      return { name: file.name, value: JSON.parse(source) as unknown, characters: source.length };
    } catch {
      return invalid(file.name, 'valid JSON');
    }
  }));
  const report = normalizeReport(data);
  const references = new Set(report.detection?.findings.flatMap(item =>
    [item.screenshots?.baseline, item.screenshots?.failing].filter((value): value is string => !!value)) ?? []);
  for (const shot of report.detection?.workflow?.shots ?? []) references.add(shot);
  const images: Record<string, string> = {};
  const names = new Set<string>();
  for (const file of imageFiles) {
    if (names.has(file.name)) invalid(file.name, 'a unique screenshot filename');
    names.add(file.name);
    if (file.size > 10 * 1024 * 1024) invalid(file.name, 'a PNG no larger than 10 MiB');
    const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    if (signature.join(',') !== '137,80,78,71,13,10,26,10') invalid(file.name, 'a PNG image');
    const matched = [...references].filter(reference =>
      /^runs\/[^/]+\/screenshots\/[^/]+\.png$/i.test(reference) &&
      !reference.includes('..') && reference.endsWith(`/screenshots/${file.name}`));
    if (matched.length !== 1) invalid(file.name, 'one referenced screenshot in this report');
  }
  for (const file of imageFiles) {
    const reference = [...references].find(value => value.endsWith(`/screenshots/${file.name}`));
    if (reference) images[reference] = URL.createObjectURL(file);
  }
  return { ...report, images };
}

// Interpret only reviewed rule IDs. A baseline alone cannot establish intent.
export function findingGuidance(finding: Finding) {
  const expectations = new Map([
    ['mutation-idempotency-isolated-backend', 'Repeating the same action should not create duplicate persisted records.'],
    ['ui-recovery-on-http-failure', 'The page should recover from a failed request instead of staying busy.'],
    ['input-output-binding:demo-shop-search-results', 'Search results should match the latest query.'],
    ['demo-search-latest-query', 'Search results should match the latest query.'],
  ]);
  const known = finding.rules.flatMap(rule => expectations.get(rule) ?? []);
  const expectation = [...new Set(known)].join(' ') || null;
  const nextStep = finding.classification === 'confirmed'
    ? 'The report records a rule violation. Check the original evidence and independently reproduce it before attributing a cause or verifying a fix.'
    : finding.classification === 'suspected'
      ? 'A difference alone cannot establish a defect. Confirm the intended visible result and compare it with the recorded behavior.'
      : 'Classification is unavailable. Review the original verdict and rule evidence before drawing conclusions.';
  return { expectation, nextStep };
}
