import { readFileSync } from 'node:fs';
import { test as base, type Request, type Route, type Response, type Frame } from '@playwright/test';
import { z } from 'zod';
import { verifyTarget, isInScope } from '../../src/engine/scope.js';
import { CaseSchema, OperationSchema, HTTP_METHODS, Slug, type Case } from '../../src/v2/domain/schemas.js';
import { startLog } from './events.js';

/** What the fixture needs from a manifest case. A coordinated run passes the whole case in OUTOFORDER_CASE_FILE. */
export type OooCase = Pick<Case, 'operations' | 'pair'> & Partial<Pick<Case, 'renderSignal' | 'timing'>>;

const selection = z.object({
  operations: z.array(OperationSchema).length(2),
  pair: z.object({ earlier: Slug, later: Slug }),
  renderSignal: Slug.optional(),
  timing: z.object({ pendingTimeoutMs: z.number().int().min(100), releaseGapMs: z.number().int().min(0) }).partial().optional(),
}).refine(({ operations, pair }) =>
  pair.earlier !== pair.later &&
  [pair.earlier, pair.later].every(id => operations.some(op => op.id === id)) &&
  operations.every(o => ['GET', 'HEAD'].includes(o.method) && !/[{}]/.test(o.path)),
  'Expected a pair of distinct declared reads with literal paths');

export { expect } from '@playwright/test';

type Fixture = {
  /** Wait until the declared read has left the page (and, when instrumented, is being held). */
  pending(id: string): Promise<void>;
  /** Call once the later result is visible. In reverse order the earlier reply is released only after this. */
  rendered(): Promise<void>;
  /** Wait until both declared responses reached the page. */
  settled(): Promise<void>;
};
function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

function loadCase(fromTest: OooCase | undefined) {
  const file = process.env.OUTOFORDER_CASE_FILE;
  // The coordinator's copy is the approved one (it is inside the plan digest), so it wins over test.use().
  return selection.parse(file ? CaseSchema.parse(JSON.parse(readFileSync(file, 'utf8'))) : fromTest);
}

export const test = base.extend<{ ooo: Fixture; oooCase: OooCase | undefined }>({
  oooCase: [undefined, { option: true }],
  ooo: async ({ browser, context, baseURL, oooCase }, use) => {
    const target = await verifyTarget(baseURL ?? '', undefined);
    if (target.method !== 'localhost' || !target.origin) throw Error('Expected a loopback baseURL');
    const origin = target.origin;
    const approved = process.env.OUTOFORDER_ORIGIN;
    if (approved && approved !== origin) throw Error('TARGET_NOT_AUTHORIZED: baseURL differs from the manifest target');
    const selected = loadCase(oooCase);
    const pendingTimeoutMs = selected.timing?.pendingTimeoutMs ?? 5_000;
    const releaseGapMs = selected.timing?.releaseGapMs ?? 0;
    const pair = [selected.pair.earlier, selected.pair.later].map(id =>
      selected.operations.find(op => op.id === id)!).map(op => ({
      id: op.id, op, seen: signal(), held: signal(), release: signal(), done: signal(),
      request: undefined as Request | undefined, heldAt: 0, cancelled: false,
    }));
    const [earlier, later] = pair as [typeof pair[0], typeof pair[0]];
    const log = startLog(browser.version());
    const emit = log?.emit;
    const mode = log?.schedule ?? 'native';
    const routed = mode !== 'native';
    const shamHoldMs = mode === 'sham' ? z.coerce.number().int().min(0).max(600_000).parse(process.env.OUTOFORDER_SHAM_HOLD_MS ?? 0) : 0;
    const matches = (url: URL) => isInScope(url.href, origin) ? pair.filter(({ op }) =>
      op.path === url.pathname && Object.entries(op.query ?? {}).every(([key, value]) =>
        url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value)) : [];
    const filter = (url: URL) => matches(url).length > 0;
    const refs = new Map<Request, { ref: string; op: string | null }>();
    const responded = new Set<Request>();
    const stop = signal();
    const renderedSignal = signal();
    let stopped = false;
    /** Set when the later read never overlapped the held earlier one: stop intervening and let traffic through. */
    let bypass = false;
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
      const aborted = request.failure()?.errorText === 'net::ERR_ABORTED';
      if (link && !stopped) emit?.({ type: 'request-failed', ...link, reason: aborted ? 'aborted-by-page' : 'network-failed' });
      if (!item) return;
      // The app cancelling its own read is evidence (EARLIER_CANCELLED_BY_APP), not a lost response: keep recording.
      if (aborted && !stopped) {
        item.cancelled = true;
        item.done.resolve();
        return;
      }
      fail(item.id, 'LOST_RESPONSE');
    }
    async function intercept(route: Route) {
      const item = pair.find(x => x.request === route.request());
      if (!item || bypass) return route.fallback();
      const ref = refs.get(route.request())!.ref;
      try {
        const upstream = await route.fetch({ maxRedirects: 0 });
        try {
          response(route.request(), upstream.status());
          if (upstream.status() >= 300 && upstream.status() < 400) throw Error('Redirect');
          await upstream.body();
          if (!stopped) {
            emit?.({ type: 'held', ref, op: item.id });
            item.heldAt = performance.now();
            item.held.resolve();
            await Promise.race([item.release.promise, stop.promise]);
          }
          if (stopped) return await route.abort();
          if (item.cancelled) return;
          emit?.({ type: 'released', ref, op: item.id });
          await route.fulfill({ response: upstream });
        } finally {
          await upstream.dispose();
        }
      } catch {
        if (item.cancelled) return;
        if (!stopped) emit?.({ type: 'request-failed', ref, op: item.id, reason: 'route-error' });
        fail(item.id, 'LOST_RESPONSE');
        await route.abort().catch(() => {});
      }
    }
    /** True if `promise` settled within `ms`; false on timeout or stop. */
    const within = (promise: Promise<unknown>, ms: number) =>
      Promise.race([promise.then(() => true), sleep(ms).then(() => false), stop.promise.then(() => false)]);
    async function schedule() {
      await Promise.race([earlier.held.promise, later.held.promise, stop.promise]);
      if (stopped) return;
      // The other read must arrive while the first is held; otherwise there is nothing to reorder.
      if (!await within(Promise.all([earlier.held.promise, later.held.promise]), pendingTimeoutMs)) {
        if (stopped) return;
        bypass = true;
        earlier.release.resolve();
        later.release.resolve();
        return;
      }
      const [first, second] = mode === 'reverse' ? [later, earlier] : [earlier, later];
      if (mode === 'sham') {
        // Same hold as the treatment gave the earlier read, but forward order: isolates delay from ordering.
        const wait = shamHoldMs - (performance.now() - earlier.heldAt);
        if (wait > 0) await Promise.race([sleep(wait), stop.promise]);
      }
      first.release.resolve();
      await Promise.race([first.done.promise, stop.promise]);
      if (mode === 'reverse' && selected.renderSignal) await within(renderedSignal.promise, pendingTimeoutMs);
      if (releaseGapMs) await Promise.race([sleep(releaseGapMs), stop.promise]);
      if (!stopped) second.release.resolve();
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
        async rendered() {
          if (selected.renderSignal) emit?.({ type: 'checkpoint', name: selected.renderSignal });
          renderedSignal.resolve();
          if (failure) throw failure;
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
