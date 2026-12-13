import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeReport } from '../src/features/report/report.ts';
import { buildAgentEvidence, estimateTokens, redactAgentText } from '../src/features/report/agentEvidence.ts';
import { confirmed, fullReport, scope } from './fixtures.mjs';

const normalize = value => normalizeReport([{ name: 'report.json', value }]);

test('agent export preserves classifications, reproductions, observed behavior and stable references', () => {
  const report = normalize(fullReport);
  const evidence = buildAgentEvidence(report);
  const data = JSON.parse(evidence.json);
  assert.equal(data.format, 'outoforder.agent-evidence.v1');
  assert.equal(data.findings.length, 3);

  const checkout = data.findings.find(finding => finding.id === 'checkout');
  assert.ok(checkout);
  assert.equal(checkout.expectation, 'Repeating the same action should not create duplicate persisted records.');
  assert.match(checkout.nextStep, /independently reproduce/);
  assert.match(evidence.markdown, /Rule expectation: Repeating the same action/);
  assert.equal(data.findings.find(f => f.id === 'estimate').expectation, null);
  assert.match(data.findings.find(f => f.id === 'estimate').nextStep, /difference alone/);
  assert.match(data.findings.find(f => f.id === 'legacy').nextStep, /unavailable/);
  assert.equal(checkout.reference, 'finding:checkout');
  assert.equal(checkout.classification, 'confirmed');
  assert.equal(checkout.severity, 'Critical');
  assert.deepEqual(checkout.reproductions, { passed: 3, total: 3 });
  assert.deepEqual(checkout.observed.diffs.entries[0], {
    field: 'dom',
    baseline: '<img src="https://invalid.example/remote.png">',
    failing: '<script>throw 1</script>',
  });
  assert.equal(checkout.observed.failingRequests.events[0].reference, 'finding:checkout#request/failing/0');
  assert.deepEqual(checkout.sources, ['artifact:report.json']);

  assert.equal(data.testing.counts.confirmed, 1);
  assert.equal(data.testing.counts.suspected, 1);
  assert.equal(data.testing.counts.unclassified, 1);
  assert.ok(data.testing.coverage.limitations.some(value => /Coverage was not recorded/.test(value)));
  assert.match(evidence.markdown, /## Confirmed findings \(1\)/);
  assert.match(evidence.markdown, /## Suspected divergences \(1\)/);
  assert.match(evidence.markdown, /## Unclassified findings \(1\)/);
  assert.match(evidence.markdown, /- Reproduction: 3\/3/);
  assert.match(evidence.markdown, /artifact:report\.json/);
});

test('agent export retains guided workflow evidence and reported coverage limits', () => {
  const check = { reason: 'observed', replay: true, status: 'ok', requestCount: 1, step: 2, changed: true, requestStatus: 200, requestStep: 1 };
  const report = normalizeReport([{ name: 'guided.json', value: {
    findings: [],
    workflow: {
      source: 'developer-supplied', discovered: 0, attempted: 3, replays: 3, observed: 3,
      evaluation: 'completed', reason: 'observed', checks: [check, check, check],
    },
    coverage: {
      excludedActions: { 'failed-probe': 1, 'invalid-action': 0 },
      journeys: [{ journeyId: 'guided', disposition: 'partial', cutoffSkipped: 2, completedComparisons: 0 }],
    },
  } }]);
  const data = JSON.parse(buildAgentEvidence(report).json);
  assert.equal(data.testing.status, 'Guided baseline');
  assert.match(data.testing.workflow.message, /Evaluation completed/);
  assert.equal(data.testing.coverage.known, true);
  assert.equal(data.testing.coverage.evaluated, 0);
  assert.equal(data.testing.coverage.incomplete, 1);
  assert.ok(data.testing.coverage.limitations.some(value => /partially evaluated/.test(value)));
  assert.ok(data.testing.coverage.limitations.some(value => /skipped or could not be applied/.test(value)));
  assert.ok(data.testing.coverage.limitations.some(value => /excluded from evaluation/.test(value)));
});

test('agent export supports legacy findings and imports with no detection report', () => {
  const legacy = normalizeReport([{ name: 'legacy.json', value: {
    id: 'legacy', type: 'hung-request', summary: 'Legacy history behavior',
  } }]);
  const legacyData = JSON.parse(buildAgentEvidence(legacy).json);
  assert.equal(legacyData.findings[0].classification, 'unclassified');
  assert.equal(legacyData.testing.detectionRecorded, true);
  assert.equal(legacyData.testing.coverage.known, false);
  assert.ok(legacyData.testing.coverage.limitations.some(value => /legacy report/i.test(value)));

  const noDetection = normalizeReport([{ name: 'scope.json', value: scope }]);
  const noDetectionData = JSON.parse(buildAgentEvidence(noDetection).json);
  assert.equal(noDetectionData.testing.detectionRecorded, false);
  assert.equal(noDetectionData.testing.status, null);
  assert.deepEqual(noDetectionData.findings, []);
  assert.ok(noDetectionData.testing.coverage.limitations.some(value => /No detection report was imported/.test(value)));
});

test('agent export omits or redacts credentials, paths, query values and unknown fields', () => {
  const leaky = {
    ...confirmed,
    id: 'leaky',
    summary: 'Leaked values in checkout',
    violates: ['ignored'],
    journey: {
      name: 'Checkout', pageUrl: 'http://127.0.0.1:5173/checkout?token=QUERY_SECRET#fragment',
      steps: [
        { action: 'goto', url: 'http://127.0.0.1:5173/checkout?token=QUERY_SECRET' },
        { action: 'input', selector: '#email', value: 'user@example.com' },
        { action: 'click', label: 'Pay', selector: '#pay[data-key="sk-live-SUPERSECRET"]', httpMethod: 'POST' },
      ],
    },
    failingOrder: { kind: 'duplicate', stepIndex: 2, delayMs: 0 },
    evidence: { diff: [{
      field: 'dom',
      baseline: 'ok',
      perturbed: 'Authorization: Bearer abc123 and C:\\Users\\sam\\secret.txt api_key=SUPERSECRET '
        + 'email user@example.com https://user:pass@example.com/x?token=URLSECRET',
    }] },
    consoleErrors: [
      'Authorization: Bearer abc123',
      'C:\\Users\\sam\\secret.txt',
      'sk-live-ABCDEFGHIJKLMNOP',
      'contact user@example.com',
    ],
    pageErrors: ['token=SUPERSECRET'],
    screenshots: { baseline: 'C:/Users/sam/secret.png', failing: 'runs/demo/screenshots/failing.png' },
    requestTimeline: [{
      index: 0, method: 'POST', url: 'http://127.0.0.1:5173/api/orders?token=URLSECRET#fragment',
      sentAt: 0, deliveredAt: 10, status: 201, completed: true, identity: { key: 'INTERNAL_KEY', occurrence: 0 },
    }],
    baselineTimeline: [],
  };
  const report = normalize(leaky);
  const evidence = buildAgentEvidence(report);
  const data = JSON.parse(evidence.json);
  const finding = data.findings[0];

  for (const forbidden of [
    'QUERY_SECRET', 'URLSECRET', 'SUPERSECRET', 'abc123', 'INTERNAL_KEY', 'user@example.com',
    'C:/Users', 'C:\\Users', 'sk-live', 'secret.png',
  ]) {
    assert.equal(evidence.json.includes(forbidden), false, `JSON leaked ${forbidden}`);
    assert.equal(evidence.markdown.includes(forbidden), false, `Markdown leaked ${forbidden}`);
  }
  assert.equal(finding.journey.pageUrl, 'http://127.0.0.1:5173/checkout');
  assert.equal(finding.journey.steps[2].label, 'Pay');
  assert.equal('selector' in finding.journey.steps[2], false);
  assert.equal('value' in finding.journey.steps[1], false);
  assert.equal(finding.observed.failingRequests.events[0].url, 'http://127.0.0.1:5173/api/orders');
  assert.equal('identityKey' in finding.observed.failingRequests.events[0], false);
  assert.equal(finding.screenshots.failing, 'runs/demo/screenshots/failing.png');
  assert.equal(finding.screenshots.omitted, 1);
  assert.ok(finding.observed.consoleErrors.entries.every(value => value.includes('[redacted')));
  assert.ok(evidence.omitted.some(value => /selectors, input values/.test(value)));
  assert.ok(evidence.omitted.some(value => /query strings, fragments and credentials/.test(value)));
  assert.ok(evidence.omitted.some(value => /error text is redacted/.test(value)));
  assert.match(redactAgentText('Authorization: Bearer abc123'), /\[redacted/);
});

test('agent export uses the same character estimate for original and compact artifacts', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abcde'), 2);

  const many = Array.from({ length: 40 }, (_, index) => ({
    ...confirmed,
    id: `checkout-${index}`,
    summary: `Checkout created two orders ${index}`,
    evidence: { diff: [{ field: 'dom', baseline: 'b'.repeat(1200), perturbed: 'f'.repeat(1200) }] },
  }));
  const report = normalizeReport([{ name: 'findings.json', value: many }]);
  assert.equal(report.sourceCharacters, JSON.stringify(many).length);
  const evidence = buildAgentEvidence(report);
  assert.equal(evidence.stats.originalTokens, Math.ceil(report.sourceCharacters / 4));
  assert.equal(evidence.stats.markdownTokens, estimateTokens(evidence.markdown));
  assert.equal(evidence.stats.jsonTokens, estimateTokens(evidence.json));
  assert.equal(evidence.stats.markdownReductionPercent, Math.round((1 - evidence.stats.markdownTokens / evidence.stats.originalTokens) * 100));
  assert.equal(evidence.stats.jsonReductionPercent, Math.round((1 - evidence.stats.jsonTokens / evidence.stats.originalTokens) * 100));
  assert.ok(evidence.stats.jsonTokens < evidence.stats.originalTokens);
  assert.ok(evidence.stats.markdownTokens < evidence.stats.jsonTokens);
  assert.match(evidence.stats.disclaimer, /not a measured coding-agent token, cost or time saving/);
  assert.match(evidence.json, /"method":"ceil\(characters \/ 4\)"/);
  assert.match(evidence.markdown, /method: ceil\(characters \/ 4\)/);
});

test('agent export reads original file characters when provided by the importer', () => {
  const report = normalizeReport([
    { name: 'a.json', value: [confirmed], characters: 1000 },
    { name: 'scope.json', value: scope, characters: 500 },
  ]);
  assert.equal(report.sourceCharacters, 1500);
  assert.equal(buildAgentEvidence(report).stats.originalTokens, 375);
});

test('axe stays independent and strips selectors and unknown fields from deterministic exports', () => {
  const accessibility = {source:'axe-core',status:'completed',version:'4.14.1',rules:['button-name'],
    incomplete:0,violations:[{id:'button-name',impact:'critical',count:1,targets:['#private-id'],html:'private-html'}]};
  const report = normalize({...fullReport,accessibility});
  const evidence = buildAgentEvidence(report);
  assert.deepEqual(evidence,buildAgentEvidence(report));
  const data = JSON.parse(evidence.json);
  assert.equal(data.findings.length,3);
  assert.equal(data.accessibility.violations[0].id,'button-name');
  assert.match(evidence.markdown,/accessibility:button-name/);
  assert.doesNotMatch(evidence.json+evidence.markdown,/private-id|private-html/);
  assert.throws(()=>normalize({...fullReport,accessibility:{...accessibility,rules:['anything']}}));
});

test('standalone page-load accessibility reports keep module outcomes, provenance and rule evidence', () => {
  const rules = ['button-name','image-alt','label','link-name','document-title','html-has-lang'];
  const modules = {workflow:{status:'not-requested'},reliability:{status:'not-requested'},accessibility:{status:'completed'}};
  const accessibility = {source:'axe-core',status:'completed',version:'4.14.1',scope:'page-load',rules,incomplete:1,
    incompleteRules:['label'],passed:['link-name','document-title','html-has-lang'],inapplicable:1,
    violations:[{id:'button-name',impact:'critical',count:2,targets:['#a','#b']}]};
  const report = normalize({findings:[],accessibility,modules});
  assert.equal(report.detection.status,'Accessibility only');
  assert.equal(report.detection.accessibility.scope,'page-load');
  const evidence = buildAgentEvidence(report);
  const data = JSON.parse(evidence.json);
  assert.equal(data.findings.length,0);
  assert.equal(data.modules.workflow.status,'not-requested');
  assert.deepEqual(data.accessibility.passed,accessibility.passed);
  assert.deepEqual(data.accessibility.incompleteRules,['label']);
  assert.match(data.accessibility.scope,/independent page load/);
  assert.match(evidence.markdown,/## Module outcomes/);
  assert.match(evidence.markdown,/- accessibility: completed/);
  assert.match(evidence.markdown,/accessibility:button-name · critical · 2 affected/);
  assert.doesNotMatch(evidence.json+evidence.markdown,/#a|#b/);
  // Failed workflow with independent accessibility still round-trips, and inconsistent evidence is rejected.
  const failed = normalize({findings:[],accessibility,modules:{...modules,workflow:{status:'unsupported',reason:'unsupported-or-unsafe-control'}}});
  assert.equal(failed.detection.modules.workflow.status,'unsupported');
  assert.throws(()=>normalize({findings:[],accessibility:{...accessibility,passed:['button-name']},modules}));
  assert.throws(()=>normalize({findings:[],accessibility,modules:{...modules,accessibility:{status:'done'}}}));
  assert.equal(normalize(fullReport).detection.modules,undefined);
});
