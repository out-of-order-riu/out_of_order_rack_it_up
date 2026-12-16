import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = 'showcase-dist';
const html = readFileSync(join(root, 'index.html'), 'utf8');
const referenced = new Set([...html.matchAll(/(?:href|src)="[.]\/(assets\/[^"]+)"/g)].map(m => m[1]));
assert(referenced.size > 0);
let size = 0;
for (const file of readdirSync(root, { recursive: true })) {
  const path = join(root, file);
  if (file === 'assets') continue;
  assert.match(file.replaceAll('\\', '/'), /^(index\.html|assets\/[\w.-]+\.(css|js))$/);
  if (file !== 'index.html') assert(referenced.delete(file.replaceAll('\\', '/')), 'Unexpected or stale asset. Build into fresh output.');
  size += statSync(path).size;
  assert.doesNotMatch(readFileSync(path, 'utf8'), /\/api\/|OUTOFORDER_|ledger\.sqlite|127\.0\.0\.1:5174|localhost:5175|storageState|\.v2\.json|mcp_servers|mcpServers|project_doctor|McpSetup|node_modules\//);
}
assert.equal(referenced.size, 0);
assert(size <= 20 * 1024 ** 2);
const data = JSON.parse(readFileSync('src/showcase/samples/results.json'));
const stages = ['requested','supported','reached','control-valid','intervention-verified','evaluated','confirmed'];
assert.deepEqual(Object.keys(data.funnel.stages), stages);
const stops = {};
for (const row of data.cases) {
  assert.deepEqual(Object.keys(row).sort(), ['caseId','code','counts','disposition','stoppedAt']);
  assert.match(row.caseId, /^[a-z][a-z0-9-]+$/);
  assert(['confirmed','intermittent','timing-sensitive','suspected','no-violation-observed','inapplicable','inconclusive'].includes(row.disposition));
  assert(row.stoppedAt === null || stages.includes(row.stoppedAt));
  if (row.code) stops[row.code] = (stops[row.code] ?? 0) + 1;
  for (const role of ['native','control','treatment','sham','confirm-control','confirm-treatment']) {
    const { run, valid, violated } = row.counts[role];
    assert([run, valid, violated].every(Number.isSafeInteger) && run >= valid && valid >= violated && violated >= 0);
  }
}
assert.deepEqual(stops, data.funnel.stops);
for (const [i, stage] of stages.entries()) {
  assert.equal(data.funnel.stages[stage], data.cases.filter(c => !i || !c.stoppedAt || stages.indexOf(c.stoppedAt) > i).length);
}
console.log('Static showcase checked', size, 'bytes');

// Reject unreviewed fields before treating static output as a delivery artifact.
function keys(object, fields) {
  assert.deepEqual(Object.keys(object).sort(), fields.split(' ').sort());
}
keys(data, 'state funnel cases');
keys(data.funnel, 'stages stops');
assert.equal(data.state, 'recorded');
assert.equal(new Set(data.cases.map(row => row.caseId)).size, data.cases.length);
for (const row of data.cases) {
  if (row.code !== null) assert.match(row.code, /^[A-Z_]+$/);
  keys(row.counts, 'native control treatment sham confirm-control confirm-treatment');
  for (const counts of Object.values(row.counts)) keys(counts, 'run valid violated');
}

for (const [id, source, index] of [
  ['search', '../docs/sample-report', 0],
  ['spinner', '../docs/sample-report', 1],
  ['checkout', 'offline-demo', 0],
]) {
  const sample = JSON.parse(readFileSync('src/showcase/samples/' + id + '.json'));
  keys(sample, 'scope report');
  keys(sample.scope, 'target origin method verifiedAt');
  keys(sample.report, 'findings');
  assert.equal(sample.report.findings.length, 1);
  const raw = JSON.parse(readFileSync(source + '/detection-report.json')).findings[index];
  const { type, summary, verdict, violatedInvariants, reproductions } = raw;
  const screenshots = {};
  let bytes = JSON.stringify(sample).length;
  for (const side of ['baseline', 'failing']) {
    screenshots[side] = 'runs/demo/screenshots/' + id + '-' + side + '.png';
    const file = raw.screenshots[side].split('/').pop();
    assert.match(file, /^[\w-]+\.png$/);
    const png = readFileSync(join(source, id === 'checkout' ? 'screenshots' : '.', file));
    assert(png.readUInt32BE(16) * png.readUInt32BE(20) <= 2000000);
    bytes += png.length;
  }
  assert(bytes <= 5 * 1024 ** 2);
  assert.deepEqual(sample.report.findings[0], {
    id: raw.id, type, summary, verdict, violatedInvariants, reproductions, screenshots,
    evidence: { diff: raw.evidence.diff.filter(item => item.field === 'visibleText') },
  });
}
