import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { normalizeReport, openReport } from '../src/features/report/report.ts';
import { scoreSeverity } from '../src/features/report/severity.ts';
import { deliveryTime, eventState, inversions, shortRequest } from '../src/features/report/timeline.ts';
import { describeDisposition, describeStopCode, formatEvaluatedDenominator } from '../src/components/v2Model.ts';
import { confirmed, suspected, unknown, empty, malformed, scope, explore, fullReport } from './fixtures.mjs';

const json = (value, name = 'report.json') => ({ name, value });
const normalize = value => normalizeReport([json(value)]);

test('normalizes full report aliases, diagnostics and bundle metadata', () => {
  const report = normalizeReport([
    json([confirmed], 'findings.json'), json(scope, 'scope.json'), json(fullReport, 'detection-report.json'), json(explore, 'explore.json'),
  ]);
  assert.equal(report.target, scope.target);
  assert.deepEqual(report.scope, { ...scope, reason: undefined });
  assert.equal(report.exploration.asyncActions, 1);
  assert.equal(report.exploration.exploredAt, explore.exploredAt);
  assert.equal(report.detection.status, 'Completion unknown');
  assert.equal(report.detection.runs, 17);
  assert.deepEqual(report.detection.diagnostics, { flaky: 0, inconclusive: 1, unsafe: 2, reason: undefined });
  assert.deepEqual(report.confirmed.map(item => item.id), [confirmed.id]);
  assert.deepEqual(report.suspected.map(item => item.id), [suspected.id]);
  assert.deepEqual(report.unclassified.map(item => item.id), [unknown.id]);
  assert.deepEqual(report.counts, [1, 0, 0, 0]);
});

test('imports additive engine coverage alongside legacy findings and diagnostics', () => {
  const newer = {
    ...fullReport,
    coverage: {
      excludedActions: { 'failed-probe': 1, 'invalid-action': 0 },
      journeys: [{ journeyId: 'journey-failure', disposition: 'partial', cutoffSkipped: 18 }],
    },
  };
  const withCoverage = normalize(newer);
  const legacy = normalize(fullReport);
  assert.deepEqual(withCoverage.confirmed, legacy.confirmed);
  assert.deepEqual(withCoverage.counts, legacy.counts);
  assert.deepEqual(withCoverage.detection.coverage, {
    known: true, journeys: 1, evaluated: 0, incomplete: 1, unevaluated: 0, skipped: 18, excludedActions: 1,
  });
});

test('reports without coverage are unknown, never complete, and assistance is not assumed', () => {
  const legacy = normalize(fullReport);
  assert.deepEqual(legacy.detection.coverage, { known: false });
  assert.equal(legacy.assistance, 'unknown');
});

test('summarizes evaluated, partial and unevaluated journeys', () => {
  const report = normalize({ ...fullReport, coverage: { excludedActions: { 'failed-probe': 0, 'invalid-action': 0 }, journeys: [
    { journeyId: 'a', disposition: 'evaluated' },
    { journeyId: 'b', disposition: 'partial', stop: 'deadline', budgetSkipped: 2 },
    { journeyId: 'c', disposition: 'baseline-unusable' },
    { journeyId: 'd', disposition: 'not-started', unappliedPerturbations: 1 },
  ] } });
  assert.deepEqual(report.detection.coverage, {
    known: true, journeys: 4, evaluated: 1, incomplete: 1, unevaluated: 2, skipped: 3, excludedActions: 0,
  });
});

test('rejects malformed coverage', () => {
  assert.throws(() => normalize({ ...fullReport, coverage: { journeys: [{ journeyId: 'a', disposition: 'bogus' }] } }), /disposition/);
  assert.throws(() => normalize({ ...fullReport, coverage: { journeys: [{ journeyId: 'a', disposition: 'partial', cutoffSkipped: -1 }] } }), /cutoffSkipped/);
});

test('findings backed by semantic bindings mark the report as assisted', () => {
  const bound = { ...confirmed, id: 'bound', violatedInvariants: ['input-output-binding:demo-shop-search-results'] };
  assert.equal(normalize([bound]).assistance, 'assisted');
});

test('scores named confirmed rules and sorts with unscored last', () => {
  const second = { ...confirmed, id: 'second', severity: 'Low', violatedInvariants: ['console-only'] };
  const unscored = { ...confirmed, id: 'unscored', severity: undefined, violatedInvariants: ['unsupported-rule'] };
  const noRule = { ...confirmed, id: 'no-rule', violatedInvariants: [] };
  const report = normalize([second, unscored, suspected, noRule, confirmed]);
  assert.deepEqual(report.counts, [1, 0, 0, 1]);
  assert.equal(report.unscored, 1);
  assert.deepEqual(report.confirmed.map(item => item.id), ['checkout', 'second', 'unscored']);
  assert.equal(report.suspected[0].severity, undefined);
  assert.equal(report.unclassified[0].id, 'no-rule');
  assert.equal(report.unclassified[0].severity, undefined);
});

test('uses the highest applicable named rule and never scores review-only evidence', () => {
  assert.equal(scoreSeverity('confirmed', ['console-only', 'wrong-page-effect', 'stale-overwrite']), 'Critical');
  assert.equal(scoreSeverity('confirmed', ['ui-recovery-on-http-failure']), 'High');
  assert.equal(scoreSeverity('confirmed', ['wrong-page-effect']), 'Medium');
  assert.equal(scoreSeverity('confirmed', ['no-stale-effect-after-navigate-away']), 'Medium');
  assert.equal(scoreSeverity('confirmed', ['console-only']), 'Low');
  assert.equal(scoreSeverity('confirmed', ['unsupported-rule']), undefined);
  assert.equal(scoreSeverity('suspected', ['mutation-idempotency-isolated-backend']), undefined);
  assert.equal(scoreSeverity('unclassified', ['stale-overwrite']), undefined);
  assert.equal(normalize([{ ...confirmed, severity: 'Low' }]).confirmed[0].severity, 'Critical');
});

test('timeline identifies completed delivery inversions without inventing pending duration', () => {
  const events = [
    { index: 0, method: 'GET', url: 'http://local.test/api/search?q=re', sentAt: 0, deliveredAt: 80, completed: true },
    { index: 1, method: 'GET', url: '/api/search?q=react', sentAt: 5, deliveredAt: 30, completed: true },
    { index: 2, method: 'GET', url: '/api/hung', sentAt: 10, deliveredAt: 100, completed: false, failedMode: 'timeout' },
  ];
  assert.deepEqual(inversions(events), [{ earlier: 0, later: 1 }]);
  assert.equal(shortRequest(events[0]), 'GET /api/search?q=re');
  assert.equal(deliveryTime(events[2]), undefined);
  assert.equal(eventState(events[2]), 'Timed out');
  assert.equal(deliveryTime({ ...events[1], deliveredAt: 5, sentAt: 5 }), 5);
  assert.deepEqual(inversions([]), []);
  const missing = normalize([{ ...confirmed, requestTimeline: [{ index: 0, method: 'GET', url: '/api/pending', sentAt: 0, completed: false }] }]);
  assert.equal(missing.confirmed[0].failingRequests[0].deliveredAt, undefined);
  const missingSend = normalize([{ ...confirmed, requestTimeline: [{ index: 0, method: 'GET', url: '/api/response', deliveredAt: 50, completed: true }] }]);
  assert.equal(missingSend.confirmed[0].failingRequests[0].sentAt, undefined);
  assert.equal(deliveryTime(missingSend.confirmed[0].failingRequests[0]), 50);
});

test('keeps explicit evidence, empty evidence and missing evidence distinct', () => {
  const report = normalize([confirmed, suspected]);
  const item = report.confirmed[0];
  assert.equal(item.perturbation.stepIndex, 1);
  assert.equal(item.journey.steps[1].selector, '#pay');
  assert.equal(item.diffs[0].failing, '<script>throw 1</script>');
  assert.equal(item.screenshots.baseline, 'C:/private/scan.png');
  assert.equal(report.target, confirmed.journey.pageUrl);
  assert.equal(item.failingRequests[0].sentAt, 0);
  assert.deepEqual(item.baselineRequests, []);
  assert.equal(report.suspected[0].baselineRequests, undefined);
  assert.equal(report.suspected[0].consoleErrors, undefined);
});

test('preserves absence and explicit cancellation or exhaustion', () => {
  const report = normalize(empty);
  assert.deepEqual(report.counts, [0, 0, 0, 0]);
  assert.equal(report.scope, undefined);
  assert.equal(report.target, undefined);
  assert.equal(normalize(explore).detection, undefined);
  assert.equal(normalize({ findings: [], budgetReport: { cancelled: true } }).detection.status, 'Cancelled');
  assert.equal(normalize({ findings: [], budgetReport: { exhausted: true } }).detection.status, 'Incomplete');
  assert.equal(normalize({ findings: [], budgetReport: { unsafeOverlapHalted: true } }).detection.status, 'Incomplete');
});

test('rejects malformed shapes, invalid evidence and contradictory inputs', () => {
  assert.throws(() => normalize(malformed), /report.json.findings/);
  assert.throws(() => normalize({ stats: {} }), /detection report/);
  assert.throws(() => normalize([{ ...confirmed, reproductions: { passed: 4, total: 3 } }]), /passed count/);
  assert.throws(() => normalize([{ ...confirmed, requestTimeline: [{ index: 0 }] }]), /requestTimeline\[0\].method/);
  assert.throws(() => normalize([confirmed, confirmed]), /unique finding IDs/);
  assert.throws(() => normalize({ ...fullReport, findings: [] }), /matching findings/);
  assert.throws(() => normalizeReport([json(fullReport), json([])]), /matches the full report/);
  assert.throws(() => normalizeReport([json(fullReport), json([confirmed]), json([confirmed])]), /single standalone/);
  assert.throws(() => normalizeReport([json(confirmed), json({ ...scope, target: 'https://example.org', origin: 'https://example.org' })]), /same origin/);
});

test('reads the three repository legacy examples as unclassified', async () => {
  for (const file of ['finding-racy-search.json', 'finding-double-submit.json', 'finding-endless-spinner.json']) {
    const value = JSON.parse(await readFile(new URL(`../../samples/${file}`, import.meta.url), 'utf8'));
    const report = normalize(value);
    assert.equal(report.unclassified.length, 1);
    assert.equal(report.unclassified[0].severity, undefined);
    assert.equal(report.confirmed.length, 0);
    assert.equal(report.suspected.length, 0);
  }
});

test('opens browser files and rejects invalid JSON or wrong file types', async () => {
  const report = await openReport([new File([JSON.stringify(empty)], 'empty.json')]);
  assert.deepEqual(report.sources, ['empty.json']);
  await assert.rejects(openReport([new File(['{'], 'broken.json')]), /broken.json: expected valid JSON/);
  await assert.rejects(openReport([new File(['[]'], 'report.txt')]), /JSON or PNG files/);
  await assert.rejects(openReport([new File([JSON.stringify([confirmed])], 'report.json'), new File(['fake'], 'baseline.png')]), /expected a PNG image/);
});


test('workflow imports distinguish source and require evidence for completion', () => {
  const check = {reason:'observed', replay:true, status:'ok',requestCount:1,step:2,changed:true,requestStatus:200,requestStep:1};
  const workflow = {source:'developer-supplied',discovered:0,attempted:3,replays:3,observed:3,
    evaluation:'completed',reason:'observed',checks:[check,check,check]};
  const read = data => normalize({findings:[],workflow:data}).detection.workflow;
  assert.match(read(workflow).message,/Evaluation completed/);
  assert.throws(()=>read({...workflow,checks:[]}));
  assert.throws(()=>read({...workflow,source:'automatic'}));
  assert.match(read({source:'automatic',discovered:1,attempted:1,replays:3,observed:0,
    evaluation:'inconclusive',reason:'no-declared-outcome'}).message,/inconclusive/);
  assert.equal(normalize({findings:[]}).detection.workflow,undefined);
});

test('paired imports require measured overlap, intermediate evidence and a detector comparison', () => {
  const row = reverse => ({ valid:true,matched:true,overlap:true,latestBeforeEarlier:reverse,
    order: reverse?'reverse':'forward',rendered: reverse?'earlier':'latest',
    events:[{sentAt:0,deliveredAt:reverse?40:30,status:200},{sentAt:10,deliveredAt:reverse?30:40,status:200}] });
  const check={reason:'observed', replay:true, status:'ok',requestCount:1,step:2,changed:true,requestStatus:200,requestStep:1};
  const reliability={mode:'reorder',status:'evaluated',comparisons:1,ineligible:0,previous:'Ruby',expected:'Ocean',
    trials:[{applied:true,screenshot:'runs/test/screenshots/end.png'}],observations:[row(false),row(false),row(false),row(true)]};
  const imported=()=>normalize({findings:[],workflow:{source:'developer-supplied',discovered:0,attempted:3,
    replays:3,observed:3,evaluation:'completed',reason:'observed',checks:[check,check,check],reliability},
    coverage:{journeys:[{journeyId:'guided-qa',disposition:'evaluated',completedComparisons:1}]}}).detection.workflow;
  assert.equal(imported().reliability.deliveries[3].result,'Ruby');
  reliability.failureCheck={text:'Loading',status:'passed'};
  reliability.trials[0].status='ok';
  assert.throws(imported, /completed GET abort evaluation/);
  reliability.mode='abort';
  assert.equal(imported().reliability.failureCheck.status,'passed');
  reliability.status='inconclusive';
  assert.throws(imported, /completed GET abort evaluation/);
  reliability.status='evaluated';
  reliability.trials[0].status='replay-failed';
  assert.throws(imported, /completed GET abort evaluation/);
  delete reliability.failureCheck;
  reliability.mode='reorder';
  reliability.observations[3].latestBeforeEarlier=false;
  assert.throws(imported);
  reliability.observations[3]=row(true);
  reliability.observations[3].events[1].sentAt=50;
  assert.throws(imported);
  reliability.observations[3]=row(true);
  reliability.comparisons=0;
  assert.throws(imported);
});

test('separates unsupported schedules from attempted but inconclusive trials', () => {
  const rows = [
    { ineligiblePerturbations: 20 },
    { eligibilityIssue: 'no-request-pair' },
    { executions: { perturbation: 1 }, comparisonInconclusive: 1 },
    { disposition: 'baseline-unusable', baselineIssue: 'execution-failed' },
    { disposition: 'evaluated', completedComparisons: 1 },
  ];
  const { detection } = normalize({ ...fullReport, coverage: { journeys: rows.map((row,i) =>
    ({ journeyId: String(i), disposition: 'no-correctness-checks', ...row })) } });
  assert.deepEqual(detection.outcomes.map(row => row.label),
    ['Unsupported', 'Unsupported', 'Inconclusive', 'Unusable baseline', 'Evaluated']);
});

test('bounded review ranks observed transitions without copying fixture data or treating links as checks', () => {
  const baseUrl = 'http://127.0.0.1:8301';
  const pageUrl = baseUrl+'/list';
  const item = {kind:'input',pageUrl,async:true,httpMethod:'GET',probeStatus:'completed',requestUrlPattern:'/items',
    selector:'#filter',label:'private',sampleValues:['private'],observation:{control:'input',textChanged:true,navigated:false,requests:1}};
  const actions = [item,item,{...item,kind:'link'},{...item,pageUrl:'http://127.0.0.1:8302/'},
    {...item,selector:'[name=private]'},{...item,probeStatus:'failed'},{...item,httpMethod:'POST'},
    ...Array.from({length:20},(_,i)=>({...item,selector:'#key'+i,observation:{...item.observation,requests:2}}))];
  const {review} = normalize({...explore,baseUrl,pages:[pageUrl],actions}).exploration;
  assert.equal(review.candidates,21);
  assert.equal(review.options.length,13);
  assert.equal(review.navigation,1);
  assert.equal(review.duplicates,1);
  assert.equal(review.getCandidates,1);
  assert.equal(review.options[0].path,'/items');
  assert.doesNotMatch(JSON.stringify(review),/private|8302/);
  assert.equal(normalize(explore).exploration.review.candidates,undefined);
});

test('page assertions cannot import as reliability or lose required secondary evidence', () => {
  const check = {reason:'observed',status:'ok',replay:true,changed:false,matchedText:true,matchedAdditional:true};
  const workflow = {source:'developer-supplied',discovered:0,attempted:3,replays:3,observed:3,
    assertion:{kind:'page',expected:'Sky',also:'Blue'},reason:'observed',evaluation:'completed',checks:[check,check,check]};
  const report = {findings:[],workflow};
  assert.equal(normalize(report).detection.workflow.verified,true);
  assert.throws(()=>normalize({...report,workflow:{...workflow,reliability:{}}}));
  check.matchedAdditional = false;
  assert.throws(()=>normalize(report));
});

test('V2 denominator calls abstentions not evaluated, never missing', () => {
  const text = formatEvaluatedDenominator({ requested: 6, evaluated: 4 });
  assert.equal(text.headline, '4 of 6 evaluated');
  assert.equal(text.missingText, '2 not evaluated');
  assert.equal(formatEvaluatedDenominator({ requested: 0 }).available, false);
});

test('V2 abstention text names the recorded cause, not always overlap', () => {
  assert.doesNotMatch(describeDisposition('inconclusive').summary, /overlap/);
  assert.match(describeStopCode('TARGET_NOT_AUTHORIZED'), /outoforder test approve/);
  assert.match(describeStopCode('NO_OVERLAP'), /overlap/);
});
