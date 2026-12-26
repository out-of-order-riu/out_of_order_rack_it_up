/**
 * Preloaded (NODE_OPTIONS=--import) into the Playwright workers of a project under test, so its tests run unchanged.
 * Baseline: record the GET reads each test makes. Replay: deliver one pair of replies in a chosen order, then
 * make the test's next locator assertion hold *after* both replies landed, not only before the late one.
 * Self-contained on purpose: it runs inside someone else's process.
 */
import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Browser, BrowserContext, BrowserType, Locator, Page, Request, Route } from 'playwright';

export interface TestKey { project: string; file: string; line: number; title: string }
export interface Replay { mode: 'reverse' | 'sham'; test: TestKey; page: string; group: string; earlier: number }
export interface HookConfig {
  /** The project's own Playwright packages: patching any other copy would do nothing. */
  core: string;
  testLib: string;
  events: string;
  /** At most one per test. */
  replays?: Replay[];
}
export type HookEvent = { test: TestKey; repeat: number } & (
  | { type: 'request'; page: string; group: string; n: number; url: string }
  | { type: 'overlap' | 'no-overlap' | 'cancelled' | 'delivered-earlier' | 'delivered-later' | 'judged' });

/** How long the earlier reply waits for the later request. Below Playwright's 5 s assertion default, so a test that needs the first reply still passes. */
const HOLD_MS = 2_000;
const GAP_MS = 100;
const SETTLE_MS = 300;
const REPLY_MS = 15_000;

/** Same endpoint, ignoring the query and ID-like segments: replies to these usually fill the same part of the screen. */
export function groupOf(rawUrl: string): string {
  const url = new URL(rawUrl);
  const path = url.pathname.split('/').map(s => (/^\d+$|^[0-9a-f]{8}-?[0-9a-f-]{12,}$/i.test(s) ? '{id}' : s)).join('/');
  return `GET ${url.hostname}${path}`; // no port: a project may start its server on a free one each run
}

const sleep = (ms: number): Promise<unknown> => new Promise(resolve => { setTimeout(resolve, ms); });
function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
const within = (promise: Promise<unknown>, ms: number) => Promise.race([promise.then(() => true), sleep(ms).then(() => false)]);

type ExpectResult = { matches: boolean };
type LocatorInternals = Locator & { _expect(expression: string, options: { isNot?: boolean; timeout?: number }): Promise<ExpectResult> };

function install(cfg: HookConfig) {
  const require = createRequire(import.meta.url);
  const core = require(cfg.core) as Record<'chromium' | 'firefox' | 'webkit', BrowserType>;
  const patched = new WeakSet();
  const once = (target: object, patch: () => void) => { if (!patched.has(target)) { patched.add(target); patch(); } };
  const gates = new WeakMap<Request, () => Promise<void>>();
  const judges = new WeakMap<Page, () => Promise<boolean>>();
  const contextsPerTest = new Map<string, number>();

  function patchRoute(route: Route) {
    const proto = Object.getPrototypeOf(route) as Route;
    once(proto, () => {
      /* eslint-disable @typescript-eslint/unbound-method -- called with the original `this` below */
      const { fulfill, continue: resume } = proto;
      /* eslint-enable @typescript-eslint/unbound-method */
      // Gate every reply here, so a test's own page.route() mocks are reordered too.
      proto.fulfill = async function (this: Route, options) {
        await gates.get(this.request())?.();
        return fulfill.call(this, options);
      };
      proto.continue = async function (this: Route, options) {
        if (!gates.has(this.request())) return resume.call(this, options);
        const response = await this.fetch(options).catch(() => null);
        return response ? this.fulfill({ response }) : this.abort('failed');
      };
    });
  }

  /** Reach Route.prototype before a test's own handler uses it, keeping unroute(url, handler) working. */
  function watchRoutes(target: Page | BrowserContext) {
    type Handler = Parameters<Page['route']>[1];
    const wrapped = new Map<Handler, Handler>();
    const route = target.route.bind(target);
    const unroute = target.unroute.bind(target);
    target.route = (url, handler, options) => {
      const inner: Handler = (r, request) => { patchRoute(r); return handler(r, request) as unknown; };
      wrapped.set(handler, inner);
      return route(url, inner, options);
    };
    target.unroute = (url, handler) => unroute(url, handler && (wrapped.get(handler) ?? handler));
  }

  function patchExpect(page: Page) {
    const proto = Object.getPrototypeOf(page.locator('html')) as LocatorInternals;
    once(proto, () => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the original `this` below
      const original = proto._expect;
      proto._expect = async function (this: LocatorInternals, expression, options) {
        const result = await original.call(this, expression, options);
        if (result.matches === !!options.isNot || !await judges.get(this.page())?.()) return result;
        return original.call(this, expression, { ...options, timeout: 1_000 });
      };
    });
  }

  async function watch(context: BrowserContext) {
    let info;
    try { info = (require(cfg.testLib) as typeof import('playwright/test')).test.info(); } catch { return; } // outside a test (worker fixture, global setup)
    const test: TestKey = { project: info.project.name, file: info.file, line: info.line, title: info.titlePath.slice(1).join(' ') };
    const repeat = info.repeatEachIndex;
    const contextIndex = contextsPerTest.get(info.testId) ?? 0;
    contextsPerTest.set(info.testId, contextIndex + 1);
    const emit = (event: Record<string, unknown>) => { appendFileSync(cfg.events, JSON.stringify({ test, repeat, ...event }) + '\n'); };

    const replay = cfg.replays?.find(r => JSON.stringify(r.test) === JSON.stringify(test));
    const reply = () => ({ seen: signal(), ready: signal(), done: signal(), request: null as Request | null });
    const [earlier, later] = [reply(), reply()];
    let missed = false;
    let settled = false;

    async function turn(isEarlier: boolean) {
      (isEarlier ? earlier : later).ready.resolve();
      if (!replay || missed) return;
      if (isEarlier) {
        if (!await within(later.seen.promise, HOLD_MS)) { missed = true; emit({ type: 'no-overlap' }); return; }
        emit({ type: 'overlap' });
        // Both modes hold the earlier reply equally long; only the delivery order differs.
        await within(replay.mode === 'reverse' ? later.done.promise : later.ready.promise, REPLY_MS);
        await sleep(GAP_MS);
      } else if (replay.mode === 'sham') {
        await within(earlier.done.promise, REPLY_MS);
        await sleep(GAP_MS);
      }
    }

    const pages: Page[] = [];
    const counts = new Map<string, number>();
    const adopt = (page: Page) => {
      if (pages.includes(page)) return;
      pages.push(page);
      if (!replay || replay.page !== `${contextIndex}.${pages.length - 1}`) return;
      watchRoutes(page);
      patchExpect(page);
      judges.set(page, async () => {
        if (!later.request || missed || settled) return false;
        await within(Promise.all([earlier.done.promise, later.done.promise]), REPLY_MS);
        await sleep(SETTLE_MS);
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- parallel assertions wait here together
        if (!settled) emit({ type: 'judged' });
        settled = true;
        return true;
      });
    };
    context.on('page', adopt);
    context.on('request', request => {
      if (request.method() !== 'GET' || !['fetch', 'xhr'].includes(request.resourceType()) || request.redirectedFrom()) return;
      let page: Page;
      try { page = request.frame().page(); } catch { return; } // service worker
      adopt(page);
      const id = `${contextIndex}.${pages.indexOf(page)}`;
      const group = groupOf(request.url());
      const n = counts.get(`${id} ${group}`) ?? 0;
      counts.set(`${id} ${group}`, n + 1);
      if (!cfg.replays) { emit({ type: 'request', page: id, group, n, url: request.url() }); return; }
      if (!replay || id !== replay.page || group !== replay.group || (n !== replay.earlier && n !== replay.earlier + 1)) return;
      const isEarlier = n === replay.earlier;
      const item = isEarlier ? earlier : later;
      item.request = request;
      gates.set(request, () => turn(isEarlier));
      item.seen.resolve();
    });
    const finished = (request: Request, ok: boolean) => {
      const item = [earlier, later].find(x => x.request === request);
      if (!item) return;
      emit({ type: !ok ? 'cancelled' : item === earlier ? 'delivered-earlier' : 'delivered-later' });
      item.done.resolve();
    };
    context.on('requestfinished', r => { finished(r, true); });
    context.on('requestfailed', r => { finished(r, false); });
    if (replay) {
      // Registered first, so it runs last: a test's own mocks still answer their requests.
      await context.route(url => groupOf(url.href) === replay.group, async route => {
        patchRoute(route);
        await (gates.has(route.request()) ? route.continue() : route.fallback());
      });
      watchRoutes(context);
    }
  }

  for (const type of [core.chromium, core.firefox, core.webkit]) {
    const proto = Object.getPrototypeOf(type) as BrowserType;
    once(proto, () => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the original `this` below
      const launch = proto.launch;
      proto.launch = async function (this: BrowserType, options) {
        const browser = await launch.call(this, options);
        const browserProto = Object.getPrototypeOf(browser) as Browser;
        once(browserProto, () => {
          // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the original `this` below
          const newContext = browserProto.newContext;
          browserProto.newContext = async function (this: Browser, contextOptions) {
            // Requests served by a service worker cannot be held.
            const context = await newContext.call(this, { serviceWorkers: 'block', ...contextOptions });
            await watch(context);
            return context;
          };
        });
        return browser;
      };
    });
  }
}

// NODE_OPTIONS also reaches the app's own dev server: only Playwright's processes are patched.
if (process.env.OUTOFORDER_RACE && /[\\/]playwright[\\/]/.test(process.argv[1] ?? '')) install(JSON.parse(process.env.OUTOFORDER_RACE) as HookConfig);
