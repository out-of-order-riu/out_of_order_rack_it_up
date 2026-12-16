import { appendFileSync, writeFileSync } from 'node:fs';
import { test as base, type Request, type Route } from '@playwright/test';
import type { z } from 'zod';
import { verifyTarget, isInScope } from '../../src/engine/scope.js';
import { operations, settings, event } from './draft.js';

export { expect } from '@playwright/test';

type Fixture = {
  pending(id: string): Promise<void>;
  settled(): Promise<void>;
};
type Emit = (type: z.infer<typeof event>['type'], id: string, outcome?: 'passed' | 'failed') => void;

// A Playwright worker runs a single test at a time.
let record: Emit | undefined;

function recorder(config: NonNullable<ReturnType<typeof settings>>): Emit {
  const { file, ...attempt } = config;
  writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  const start = performance.now();
  let seq = 0;
  return (type, id, outcome) => {
    const line = event.parse({ ...attempt, schemaVersion: 1, seq: ++seq,
      elapsedMs: performance.now() - start, type, id, outcome });
    appendFileSync(file, JSON.stringify(line) + '\n');
  };
}

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const extended = base.extend<{ ooo: Fixture; oooOperations: z.infer<typeof operations> }>({
  oooOperations: [{}, { option: true }],
  ooo: async ({ context, baseURL, oooOperations }, use) => {
    const target = await verifyTarget(baseURL ?? '', undefined);
    if (target.method !== 'localhost' || !target.origin) throw Error('Expected a loopback baseURL');
    const origin = target.origin;
    const config = settings();
    const pair = Object.entries(operations.parse(oooOperations)).map(([id, op]) => ({
      id, op, seen: signal(), held: signal(), release: signal(), done: signal(),
      request: undefined as Request | undefined,
    }));
    const order = config?.schedule === 'reverse' ? [...pair].reverse() : pair;
    const matches = (url: URL) => isInScope(url.href, origin) ? pair.filter(({ op }) =>
      op.path === url.pathname && Object.entries(op.query).every(([key, value]) =>
        url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value)) : [];
    const filter = (url: URL) => matches(url).length > 0;
    const emit = config ? recorder(config) : undefined;
    const stop = signal();
    let stopped = false;
    let failure: Error | undefined;
    function fail(id: string, reason: string) {
      if (stopped) return;
      stopped = true;
      failure = Error(reason + ': ' + id);
      stop.resolve();
      emit?.('failed', id);
    }
    function seen(request: Request) {
      if (request.method() !== 'GET' || stopped) return;
      const found = matches(new URL(request.url()));
      const item = found[0];
      if (!item) return;
      if (found.length > 1 || item.request) return fail(item.id, 'OPERATION_AMBIGUOUS');
      item.request = request;
      emit?.('seen', item.id);
      item.seen.resolve();
    }
    function finished(request: Request) {
      const item = pair.find(x => x.request === request);
      if (!item || stopped) return;
      emit?.('delivered', item.id);
      item.done.resolve();
    }
    function failed(request: Request) {
      const item = pair.find(x => x.request === request);
      if (item) fail(item.id, 'LOST_RESPONSE');
    }
    async function intercept(route: Route) {
      const item = pair.find(x => x.request === route.request());
      if (!item) return route.fallback();
      try {
        const response = await route.fetch({ maxRedirects: 0 });
        try {
          if (response.status() >= 300 && response.status() < 400) throw Error('Redirect');
          await response.body();
          if (!stopped) {
            emit?.('held', item.id);
            item.held.resolve();
            await Promise.race([item.release.promise, stop.promise]);
          }
          if (stopped) return await route.abort();
          emit?.('released', item.id);
          await route.fulfill({ response });
        } finally {
          await response.dispose();
        }
      } catch {
        fail(item.id, 'LOST_RESPONSE');
        await route.abort().catch(() => {});
      }
    }
    async function schedule() {
      await Promise.race([Promise.all(pair.map(x => x.held.promise)), stop.promise]);
      for (const item of order) {
        if (stopped) return;
        item.release.resolve();
        await Promise.race([item.done.promise, stop.promise]);
      }
    }
    async function wait(promise: Promise<unknown>) {
      await Promise.race([promise, stop.promise]);
      if (failure) throw failure;
    }

    context.on('request', seen);
    context.on('requestfinished', finished);
    context.on('requestfailed', failed);
    record = emit;
    try {
      if (config) {
        await context.route(filter, intercept);
        void schedule();
      }
      await use({
        async pending(id) {
          const item = pair.find(x => x.id === id);
          if (!item) throw Error('Unknown operation: ' + id);
          await wait(item.seen.promise);
        },
        settled: () => wait(Promise.all(pair.map(x => x.done.promise))),
      });
      if (failure) throw failure;
    } finally {
      record = undefined;
      stopped = true;
      stop.resolve();
      context.off('request', seen);
      context.off('requestfinished', finished);
      context.off('requestfailed', failed);
      if (config) await context.unroute(filter, intercept);
    }
  },
});

// Keep Playwright's step implementation, options and skip method intact.
const step = new Proxy(extended.step, {
  apply(target, receiver, args) {
    const [title] = args;
    const emit = record;
    if (!emit || !title.startsWith('ooo:assert:')) return Reflect.apply(target, receiver, args);
    const id = title.slice('ooo:assert:'.length);
    emit('step-start', id);
    return target(...args as Parameters<typeof target>).then(
      result => { emit('step-end', id, 'passed'); return result; },
      error => { emit('step-end', id, 'failed'); throw error; },
    );
  },
});
export const test = new Proxy(extended, {
  get(target, key, receiver) {
    return key === 'step' ? step : Reflect.get(target, key, receiver);
  },
});
