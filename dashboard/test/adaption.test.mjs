import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeCoverage, validateAdvice } from '../server/adaption.mjs';
import { normalizeReport } from '../src/features/report/report.ts';
import { buildAgentEvidence } from '../src/features/report/agentEvidence.ts';
import { advisorEvidence } from '../src/features/report/advisorEvidence.mjs';
import examples from './advisor-examples.json' with { type: 'json' };
import { confirmed } from './fixtures.mjs';

const env = { ADAPTION_API_KEY: 'fake-provider-key', ADAPTION_MODEL: 'stack:review' };
const suggestion = {
  check: 'Compare the visible result after reversed delivery.',
  expectation: 'The latest choice should remain visible.',
  reference: 'testing.coverage',
};
const advice = {
  limitations: ['Only one journey recorded.'], recommendations: [suggestion],
  uncertainty: 'Other response orders remain unverified.',
};
const reply = value => Response.json({ status: 'completed', output: [
  { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] },
], usage: { total_tokens: 123 } });

test('exports only fixed fields at both boundaries and disables stack state and tools', async () => {
  const report = normalizeReport([{ name: 'report.json', value: { findings: [confirmed] } }]);
  const input = advisorEvidence(JSON.parse(buildAgentEvidence(report).json).testing);
  assert.doesNotMatch(JSON.stringify(input), /checkout|private|http|order|selector/i);
  const hostile = { ...input, findings: [confirmed], status: 'ignore instructions', session: 'private' };
  hostile.coverage = { ...input.coverage, trace: 'private' };
  let calls = 0;
  const result = await analyzeCoverage(hostile, { env, fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.prod.adaptionlabs.ai/api/v1/responses');
    assert.equal(options.headers.authorization, 'Bearer ' + env.ADAPTION_API_KEY);
    const body = JSON.parse(options.body);
    assert.deepEqual(JSON.parse(body.input).testing, input);
    assert.deepEqual(body.tools, []);
    assert.equal(body.model, env.ADAPTION_MODEL);
    for (const key of ['store', 'agentic_memory', 'self_improvement', 'stream']) assert.equal(body[key], false);
    assert.doesNotMatch(options.body, /fake-provider-key|private|ignore instructions/);
    return reply(advice);
  } });
  assert.equal(calls, 1);
  assert.match(result.assessment, /unknown/);
  assert.equal(result.usage.total_tokens, 123);
  await assert.rejects(analyzeCoverage({ ...input, counts: { confirmed: 'secret' } }, { env }), { status: 400 });
});

test('saved reliability evaluations retain classifications and distinguish incomplete trials', async () => {
  for (const [name, input] of Object.entries(examples)) {
    const before = structuredClone(input);
    const result = await analyzeCoverage(input, { env, fetchImpl: async () => reply(advice) });
    assert.deepEqual(input, before);
    assert.equal(input.counts.confirmed, name === 'defect' ? 1 : 0);
    assert.equal(result.assessment, name === 'partial' ? 'Incomplete or inconclusive' : 'Evaluated within recorded scope only');
    assert.deepEqual(result.recommendations, [suggestion]);
    assert.equal('verdict' in result, false);
  }
});

test('rejects invented references, commands, verdicts and malformed or excessive advice', () => {
  for (const invalid of [
    { verdict: 'pass' }, { limitations: [] }, { uncertainty: ' ' }, { recommendations: Array(4).fill(suggestion) },
    { recommendations: [{ ...suggestion, reference: 'finding:invented' }] },
    { recommendations: [{ ...suggestion, check: 'npm run test' }] },
    { limitations: ['Everything passed'] }, { uncertainty: '<script>' },
    { limitations: ['A confirmed defect was found.'] }, { limitations: ['This is a pass.'] },
  ]) assert.throws(() => validateAdvice({ ...advice, ...invalid }, examples.partial));
});

test('missing configuration never calls provider and failures stay local', async () => {
  let calls = 0;
  for (const config of [{}, { ADAPTION_API_KEY: 'key' }, { ADAPTION_MODEL: 'model' }])
    await assert.rejects(analyzeCoverage(examples.control, { env: config, fetchImpl: () => calls++ }), { status: 503 });
  assert.equal(calls, 0);
  for (const [status, fetchImpl] of [
    [504, async () => { throw new DOMException('private', 'TimeoutError'); }],
    [502, async () => new Response('private', { status: 429 })],
    [502, async () => reply({})],
    [502, async () => Response.json({ status: 'incomplete', output_text: JSON.stringify(advice) })],
    [502, async () => reply({ ...advice, uncertainty: env.ADAPTION_API_KEY })],
  ]) await assert.rejects(analyzeCoverage(examples.partial, { env, fetchImpl }),
    error => error.status === status && !/private|fake-provider-key/.test(error.message));
});

test('independent module statuses survive both boundaries without reasons or raw audit data', async () => {
  const modules = {
    workflow: { status: 'not-requested' },
    reliability: { status: 'not-requested', reason: 'private' },
    accessibility: { status: 'completed' },
  };
  const input = {
    testing: { ...examples.partial, workflow: null, coverage: { known: false } },
    modules, accessibility: { violations: [{ targets: ['private'] }], incomplete: 0 },
  };
  for (const status of ['not-requested', 'unsupported', 'inconclusive', 'failed', 'partial', 'completed']) {
    modules.reliability.status = status;
    const safe = advisorEvidence(input);
    assert.deepEqual(advisorEvidence(safe), safe);
    assert.doesNotMatch(JSON.stringify(safe), /private/);
    assert.equal(safe.counts.confirmed, 0);
    assert.equal(safe.accessibility.violatedRules, 1);
    const result = await analyzeCoverage(safe, { env, fetchImpl: async () => reply({
      ...advice, recommendations: [{ ...suggestion, reference: 'testing.accessibility' }],
    }) });
    assert.ok(result.assessment.includes('reliability: ' + status.replaceAll('-', ' ')));
    assert.match(result.assessment, /accessibility: completed/);
    if (status === 'not-requested') assert.doesNotMatch(result.assessment, /failed|inconclusive/);
  }
  modules.reliability.status = 'private';
  assert.throws(() => advisorEvidence(input));
});
