import { test as base, type Request, type Route, type Response, type Frame } from '@playwright/test';
import { z } from 'zod';
import { verifyTarget, isInScope } from '../../src/engine/scope.js';
import { OperationSchema, HTTP_METHODS, Slug, type Case } from '../../src/v2/domain/schemas.js';
import { startLog } from './events.js';

const selection = z.object({
  operations: z.array(OperationSchema).length(2),
  pair: z.object({ earlier: Slug, later: Slug }),
}).refine(({ operations, pair }) =>
  pair.earlier !== pair.later &&
  [pair.earlier, pair.later].every(id => operations.some(op => op.id === id)) &&
  operations.every(o => ['GET', 'HEAD'].includes(o.method) && !/[{}]/.test(o.path)),
  'Expected a pair of distinct declared reads with literal paths');

export { expect } from '@playwright/test';

type Fixture = {
  pending(id: string): Promise<void>;
  settled(): Promise<void>;
};
function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

export const test = base.extend<{ ooo: Fixture; oooCase: Pick<Case, 'operations' | 'pair'> | undefined }>({
  oooCase: [undefined, { option: true }],
  ooo: async ({ browser, context, baseURL, oooCase }, use) => {
    const target = await verifyTarget(baseURL ?? '', undefined);
    if (target.method !== 'localhost' || !target.origin) throw Error('Expected a loopback baseURL');
    const origin = target.origin;
    const selected = selection.parse(oooCase);
    const pair = [selected.pair.earlier, selected.pair.later].map(id =>
      selected.operations.find(op => op.id === id)!).map(op => ({
      id: op.id, op, seen: signal(), held: signal(), release: signal(), done: signal(),
      request: undefined as Request | undefined,
    }));
    const log = startLog(browser.version());
    const emit = log?.emit;
    const routed = !!log && log.schedule !== 'native';
    const order = log?.schedule === 'reverse' ? [...pair].reverse() : pair;
    const matches = (url: URL) => isInScope(url.href, origin) ? pair.filter(({ op }) =>
      op.path === url.pathname && Object.entries(op.query ?? {}).every(([key, value]) =>
        url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value)) : [];
    const filter = (url: URL) => matches(url).length > 0;
    const refs = new Map<Request, { ref: string; op: string | null }>();
    const responded = new Set<Request>();
    const stop = signal();
    let stopped = false;
    let failure: Error | undefined;
    function fail(id: string, reason: string) {
      if (stopped) return;
      stopped = true;
      failure = Error(reason + ': ' + id);
      stop.resolve();
    }
    function seen(request: Request) {
      if (stopped) return;
      const url = new URL(request.url());
      if (!isInScope(url.href, origin)) return;
      const found = matches(url).filter(x => x.op.method === request.method());
      const item = found[0];
      if (emit) {
        const link = { ref: 'r' + refs.size, op: found.length === 1 ? item.id : null };
        refs.set(request, link);
        emit({ type: 'request', ...link, method: z.enum(HTTP_METHODS).parse(request.method()), path: url.pathname });
      }
      if (!item) return;
      if (found.length > 1 || item.request) return fail(item.id, 'OPERATION_AMBIGUOUS');
      item.request = request;
      item.seen.resolve();
    }
    function response(request: Request, status: number) {
      const link = refs.get(request);
      if (!link || responded.has(request) || stopped) return;
      responded.add(request);
      emit?.({ type: 'response', ...link, status });
    }
    function received(res: Response) {
      response(res.request(), res.status());
    }
    function navigated(frame: Frame) {
      if (!frame.parentFrame() && isInScope(frame.url(), origin)) {
        emit?.({ type: 'navigation', path: new URL(frame.url()).pathname });
      }
    }
    function finished(request: Request) {
      const item = pair.find(x => x.request === request);
      const link = refs.get(request);
      if (link && !stopped) emit?.({ type: 'delivered', ...link });
      item?.done.resolve();
    }
    function failed(request: Request) {
      const item = pair.find(x => x.request === request);
      const link = refs.get(request);
      if (link && !stopped) emit?.({ type: 'request-failed', ...link,
        reason: request.failure()?.errorText === 'net::ERR_ABORTED' ? 'aborted-by-page' : 'network-failed' });
      if (item) fail(item.id, 'LOST_RESPONSE');
    }
    async function intercept(route: Route) {
      const item = pair.find(x => x.request === route.request());
      if (!item) return route.fallback();
      const ref = refs.get(route.request())!.ref;
      try {
        const upstream = await route.fetch({ maxRedirects: 0 });
        try {
          response(route.request(), upstream.status());
          if (upstream.status() >= 300 && upstream.status() < 400) throw Error('Redirect');
          await upstream.body();
          if (!stopped) {
            emit?.({ type: 'held', ref, op: item.id });
            item.held.resolve();
            await Promise.race([item.release.promise, stop.promise]);
          }
          if (stopped) return await route.abort();
          emit?.({ type: 'released', ref, op: item.id });
          await route.fulfill({ response: upstream });
        } finally {
          await upstream.dispose();
        }
      } catch {
        if (!stopped) emit?.({ type: 'request-failed', ref, op: item.id, reason: 'route-error' });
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
    context.on('response', received);
    const observe = (page: import('@playwright/test').Page) => page.on('framenavigated', navigated);
    if (emit) {
      context.pages().forEach(observe);
      context.on('page', observe);
    }
    try {
      if (routed) {
        await context.route(filter, intercept);
        void schedule();
      }
      await use({
        async pending(id) {
          const item = pair.find(x => x.id === id);
          if (!item) throw Error('Unknown operation: ' + id);
          await wait(item.seen.promise);
          if (id.length <= 56) emit?.({ type: 'checkpoint', name: 'pending:' + id });
        },
        async settled() {
          await wait(Promise.all(pair.map(x => x.done.promise)));
          emit?.({ type: 'checkpoint', name: 'settled' });
        },
      });
      if (failure) throw failure;
    } finally {
      context.off('response', received);
      context.off('page', observe);
      for (const page of context.pages()) page.off('framenavigated', navigated);
      stopped = true;
      stop.resolve();
      context.off('request', seen);
      context.off('requestfinished', finished);
      context.off('requestfailed', failed);
      if (routed) await context.unroute(filter, intercept);
      emit?.({ type: 'attempt-end' });
    }
  },
});
