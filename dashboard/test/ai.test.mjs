import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeFindings, normalizeGroups } from '../server/ai.mjs';

const finding = id => ({ id, type: 'race-reorder', summary: `s ${id}` });
const reply = content => async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }));

test('normalizeGroups drops invented ids, dedupes, and keeps ungrouped findings', () => {
  const groups = normalizeGroups({ groups: [
    { title: 'Search race', findingIds: ['a', 'b', 'ghost'], verdict: 'likely-real', explanation: 'x' },
    { title: 'Again', findingIds: ['a'], verdict: 'bogus' },
  ] }, ['a', 'b', 'c']);
  assert.deepEqual(groups.map(group => group.findingIds), [['a', 'b'], ['c']]);
  assert.equal(groups[0].verdict, 'likely-real');
  assert.equal(groups[1].verdict, 'unclear');
});

test('analyzeFindings refuses a missing or placeholder key', async () => {
  for (const GROQ_API_KEY of [undefined, 'your-groq-api-key-here']) {
    await assert.rejects(analyzeFindings([finding('a')], { env: { GROQ_API_KEY } }), { status: 503 });
  }
});

test('analyzeFindings validates input and maps the model answer', async () => {
  const env = { GROQ_API_KEY: 'k' };
  await assert.rejects(analyzeFindings([], { env }), { status: 400 });
  await assert.rejects(analyzeFindings([finding('a'), finding('a')], { env }), { status: 400 });
  const result = await analyzeFindings([finding('a')], { env, fetchImpl: reply({ groups: [{ title: 'T', findingIds: ['a'], verdict: 'likely-noise' }] }) });
  assert.equal(result.groups[0].verdict, 'likely-noise');
  await assert.rejects(analyzeFindings([finding('a')], { env, fetchImpl: async () => new Response('', { status: 401 }) }), { status: 502 });
});
