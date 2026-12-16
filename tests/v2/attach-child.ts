// Disposable coordinator peer for the cross-process CLI, dashboard and MCP test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { READ_LEASE_PREFIX, startReadEndpoint } from '../../src/v2/coordinator/readEndpoint.js';
import { openEvidenceStore } from '../../src/v2/evidence/store.js';
import { openLedger } from '../../src/v2/ledger/ledger.js';
import { attempt } from './fixtures.js';
import { seeded, seededCase } from './read-fixture.js';

const [home, jobId] = process.argv.slice(2);
assert(home && jobId && typeof process.send === 'function');
const ledger = openLedger(path.join(home, 'ledger.sqlite'));
const store = openEvidenceStore(path.join(home, 'evidence'));
const job = ledger.getJob(jobId);
assert(job?.projectScope);
ledger.transition(jobId, 'preparing');
ledger.transition(jobId, 'control');
const [partial] = seeded([attempt('native')]);
assert(partial);
const attemptId = randomUUID();
const record = { ...partial, attemptId, jobId, caseId: seededCase.id,
  eventLog: { ...partial.eventLog, events: partial.eventLog.events.map(event => ({ ...event, attemptId })) },
};
await store.writeAttempt(record, {
  sequence: 0, source: { revision: null, dirtyDigest: null },
  versions: { outoforder: '2', node: '24', runner: '1.65.2', browser: 'chromium', adapter: '0' }, seed: null,
});
ledger.recordAttempt({ ...record, sequence: 0 });
const holder = READ_LEASE_PREFIX + 'attachment-test';
assert(ledger.acquireLease(job.project, jobId, 'starting', 60_000).ok);
const listCases = store.listCases.bind(store);
let blockNextRead = false;
store.listCases = async (id: string) => {
  if (blockNextRead) {
    blockNextRead = false;
    process.send?.('reading');
    await setTimeout(600);
  }
  return listCases(id);
};
const endpoint = await startReadEndpoint({ ledger, store, project: job.project, projectScope: job.projectScope }, jobId,
  () => ledger.liveLease(job.project, jobId) === holder);
assert(ledger.renameLiveLease(job.project, 'starting', holder));
process.on('message', message => {
  if (message === 'block-next-read') {
    blockNextRead = true;
    process.send?.('armed');
  }
});
process.once('disconnect', () => { endpoint.close(); ledger.close(); });
process.send({ attemptId: record.attemptId });
