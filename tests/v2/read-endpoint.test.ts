import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { READ_LEASE_PREFIX, readEndpointName, readProjectTool, startReadEndpoint } from '../../src/v2/coordinator/readEndpoint.js';
import { exchangeReadFrame, readAddress, READ_TIMEOUT_MS, REQUEST_BYTES } from '../../src/v2/coordinator/readWire.js';
import { openEvidenceStore } from '../../src/v2/evidence/store.js';
import { openLedger } from '../../src/v2/ledger/ledger.js';
import { DIGEST, kase } from './fixtures.js';

it('serves scoped live reads, rejects invalid frames and recovers from read disconnects and timeouts', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ooo live reads '));
  const ledger = openLedger(path.join(dir, 'ledger.sqlite'));
  const competitor = openLedger(path.join(dir, 'ledger.sqlite'));
  const store = openEvidenceStore(path.join(dir, 'evidence'));
  const ctx = { ledger, store, project: 'mealie', projectScope: DIGEST, manifest: null, inspectProject: () => [] };
  const { job } = ledger.createJob({ ...ctx, planDigest: DIGEST, requestKey: 'first' });
  const { job: second } = competitor.createJob({ ...ctx, projectScope: 'f'.repeat(64), planDigest: DIGEST, requestKey: 'second' });
  const jobId = job.id;
  const input = { jobId };
  const name = readEndpointName(ctx.projectScope, jobId);
  const holder = READ_LEASE_PREFIX + 'first';
  const owns = () => ledger.liveLease(ctx.project, jobId) === holder;
  const request = { version: 1, projectScope: ctx.projectScope, jobId, tool: 'coverage_get', input };
  const send = (value: unknown) => exchangeReadFrame(name, JSON.stringify(value) + '\n').then(reply => reply?.toString());
  const read = () => readProjectTool({ ...ctx, ledger: competitor }, 'coverage_get', input);
  let endpoint: Awaited<ReturnType<typeof startReadEndpoint>> | undefined;

  try {
    await store.writeCase(jobId, kase);
    ledger.transition(jobId, 'preparing');
    expect(ledger.acquireLease(ctx.project, jobId, 'initial', 30_000).ok).toBe(true);
    expect(competitor.acquireLease(ctx.project, second.id, 'other', 30_000)).toEqual({ ok: false, reason: 'held', jobId });
    expect(competitor.renameLiveLease(ctx.project, 'other', READ_LEASE_PREFIX + 'other')).toBe(false);
    endpoint = await startReadEndpoint(ctx, jobId, owns);
    expect(ledger.renameLiveLease(ctx.project, 'initial', holder)).toBe(true);
    await expect(startReadEndpoint(ctx, jobId, () => false).then(duplicate => {
      duplicate.close();
    })).rejects.toThrow();
    expect(await read()).toMatchObject({ ok: true, data: { jobId, state: 'preparing', cases: [{ disposition: 'pending' }] } });

    for (const bad of [
      { ...request, version: 2 }, { ...request, projectScope: 'f'.repeat(64) },
      { ...request, jobId: second.id }, { ...request, input: { jobId: second.id } },
      { ...request, tool: 'run_cancel' }, { ...request, extra: true },
    ]) expect(await send(bad)).toBe('null');
    expect(await exchangeReadFrame(name, '€'.repeat(REQUEST_BYTES) + '\n')).toBeUndefined();
    expect(await readProjectTool({ ...ctx, projectScope: 'f'.repeat(64) }, 'coverage_get', input)).toMatchObject({
      ok: false, error: { code: 'not-found' },
    });

    const abandoned = createConnection(readAddress(name));
    await once(abandoned, 'connect');
    abandoned.write('{');
    abandoned.destroy();
    expect(await read()).toMatchObject({ ok: true });

    const stalled = createConnection(readAddress(name));
    stalled.resume();
    await once(stalled, 'connect');
    const timedOut = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('read connection stayed open')); }, READ_TIMEOUT_MS * 3);
      stalled.on('error', () => { /* Windows reports a disconnected pipe as EPIPE. */ });
      stalled.once('close', () => { clearTimeout(timer); resolve(); });
    });
    stalled.write('{');
    await timedOut.finally(() => { stalled.destroy(); });
    expect(await read()).toMatchObject({ ok: true });
    expect(ledger.getJob(jobId)?.state).toBe('preparing');

    endpoint.close();
    endpoint = undefined;
    expect(await read()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    ledger.releaseLease(ctx.project, holder, 'verified');
    ledger.transition(jobId, 'cancelled');
    expect(await read()).toMatchObject({ ok: true, data: { state: 'cancelled' } });
  } finally {
    endpoint?.close();
    competitor.close();
    ledger.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);
