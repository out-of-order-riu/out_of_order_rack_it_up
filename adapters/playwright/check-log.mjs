// Read-only contract check. Run npm run build at the repository root first.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventSchema, ROLE_SCHEDULE } from '../../dist/v2/domain/schemas.js';

const [file, earlier, later] = process.argv.slice(2);
assert(file && earlier && later, 'Usage: node check-log.mjs file.ndjson earlier-id later-id');
const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
const events = lines.map(line => EventSchema.parse(JSON.parse(line)));
const first = events[0];
assert.equal(first.type, 'attempt-start');
assert.equal(ROLE_SCHEDULE[first.role], first.schedule);
assert.equal(events.at(-1).type, 'attempt-end');
const requests = new Map();
for (const [i, event] of events.entries()) {
  assert.equal(event.seq, i);
  assert.equal(event.attemptId, first.attemptId);
  if (i) assert(event.t >= events[i - 1].t);
  if (event.type === 'attempt-start') assert.equal(i, 0);
  if (event.type === 'attempt-end') assert.equal(i, events.length - 1);
  if (event.type === 'request') {
    assert(!requests.has(event.ref));
    assert(!event.path.includes('?'));
    requests.set(event.ref, event.op);
  } else if ('ref' in event) {
    assert.equal(requests.get(event.ref), event.op);
  }
}
const ops = type => events.filter(e => e.type === type && e.op !== null).map(e => e.op);
const pair = [earlier, later];
assert.deepEqual(ops('request'), pair);
assert.deepEqual(ops('response').sort(), [...pair].sort());
assert.deepEqual(ops('delivered').sort(), [...pair].sort());
if (first.schedule === 'native') {
  assert.deepEqual(ops('held'), []);
  assert.deepEqual(ops('released'), []);
} else {
  const order = first.schedule === 'reverse' ? [...pair].reverse() : pair;
  assert.deepEqual(ops('held').sort(), [...pair].sort());
  assert.deepEqual(ops('released'), order);
  assert.deepEqual(ops('delivered'), order);
}
assert(events.some(e => e.type === 'checkpoint' && e.name === 'settled'));
console.log(first.schedule, events.length, 'valid events, delivered', ops('delivered'));
