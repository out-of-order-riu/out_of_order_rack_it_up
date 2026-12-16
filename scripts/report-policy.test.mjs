import { test } from 'node:test';
import assert from 'node:assert/strict';
import data from '../dashboard/src/showcase/samples/results.json' with { type: 'json' };
import { policy, check } from './report-policy.mjs';

function single(index) {
  const row = structuredClone(data.cases[index]);
  const stages = {};
  let reached = true;
  for (const key of Object.keys(data.funnel.stages)) {
    if (row.stoppedAt === key) reached = false;
    stages[key] = Number(reached);
  }
  return { state: 'recorded', cases: [row], funnel: { stages, stops: row.code ? { [row.code]: 1 } : {} } };
}
for (const [i, expected] of [1,0,2,2,2,2].entries()) {
  test(data.cases[i].disposition, () => assert.equal(policy(single(i)), expected));
}
test('threshold and mixed outcomes', () => {
  assert.equal(policy(single(0), 2), 0);
  assert.equal(policy(data), 2);
  assert.equal(policy(data, 0), 3);
});
test('missing coverage cannot pass', () => {
  const empty = single(1);
  empty.cases = [];
  for (const k in empty.funnel.stages) empty.funnel.stages[k] = 0;
  assert.equal(policy(empty), 2);
  const bad = single(1);
  bad.cases[0].counts.control.valid = 0;
  assert.equal(policy(bad), 2);
});
test('invalid projections and unsupported input', async () => {
  const bad = single(1);
  bad.funnel.stages.requested = 7;
  assert.equal(policy(bad), 3);
  assert.equal(policy({ findings: [] }), 3);
  for (const file of ['absent-ooo.json','../package.json','package.json','https://example.invalid/test.json'])
    assert.equal(await check([file]), 3);
  assert.equal(await check(['dashboard/src/showcase/samples/results.json']), 2);
});

test('unsupported family is incomplete', () => {
  const input = single(3);
  input.cases[0].code = 'UNSUPPORTED_FAMILY';
  input.cases[0].stoppedAt = 'supported';
  input.funnel.stops = { UNSUPPORTED_FAMILY: 1 };
  input.funnel.stages.supported = input.funnel.stages.reached = 0;
  assert.equal(policy(input), 2);
});
