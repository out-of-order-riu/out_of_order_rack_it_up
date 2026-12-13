import type { Browser, BrowserContext, Page } from 'playwright';
import type {
  ActionKind,
  JourneyStep,
  ExploredAction,
  ExploreResult,
  HttpMethod,
} from '../contracts.js';
import { installWebSocketGuard, newContext } from './browser.js';
import { isDestructive, isInScope, isReadOnlyMethod } from './scope.js';

export interface ExploreOptions {
  dependent?: boolean;
  maxDepth?: number;
  maxActions?: number;
  maxTimeMs?: number;
  /** Default false (read-only): non-GET/HEAD/OPTIONS requests are intercepted and aborted before reaching the backend. */
  allowMutations?: boolean;
  allowDestructive?: boolean;
  /** Extra pages to crawl besides the start URL (must be in scope). */
  seedUrls?: string[];
  /** Playwright storageState file (logged-in session). */
  storageState?: string;
  log?: (msg: string) => void;
}

interface Candidate {
  control: NonNullable<ExploredAction['observation']>['control'];
  readOnly: boolean;
  prefix?: JourneyStep[];
  tag: string;
  type: string;
  text: string;
  selector: string;
  href: string | null;
  inForm: boolean;
  role: string | null;
  options: string[];
}

interface Seen {
  method: string;
  url: string;
  start: number;
  end?: number;
}

const METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** Runs inside the page. Returns visible interactive elements with a stable selector each. */
const COLLECT_SCRIPT = `(() => {
  const esc = (s) => CSS.escape(s);
  const count = (sel) => { try { return document.querySelectorAll(sel).length; } catch { return 0; } };
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  const cssPath = (el) => {
    const parts = [];
    for (let n = el; n && n !== document.body && n.nodeType === 1; n = n.parentElement) {
      const sibs = n.parentElement ? Array.from(n.parentElement.children).filter((c) => c.tagName === n.tagName) : [n];
      parts.unshift(n.tagName.toLowerCase() + (sibs.length > 1 ? ':nth-of-type(' + (sibs.indexOf(n) + 1) + ')' : ''));
    }
    return 'body > ' + parts.join(' > ');
  };
  const els = Array.from(document.querySelectorAll('a[href], button, [role=button], input, select, textarea'));
  const rows = els.filter((el) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled;
  }).map((el) => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const text = norm(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.title);
    const role = el.getAttribute('role') || (tag === 'button' ? 'button' : tag === 'a' ? 'link' : null);
    return { el, tag, type, text, role };
  });
  return rows.map(({ el, tag, type, text, role }) => {
    let selector = null;
    const tid = el.getAttribute('data-testid');
    if (el.id && count('#' + esc(el.id)) === 1) selector = '#' + esc(el.id);
    else if (tid && count('[data-testid="' + tid + '"]') === 1) selector = '[data-testid="' + tid + '"]';
    else if (el.getAttribute('name') && count(tag + '[name="' + el.getAttribute('name') + '"]') === 1) selector = tag + '[name="' + el.getAttribute('name') + '"]';
    else if (role && text && rows.filter((o) => o.role === role && o.text === text).length === 1) selector = 'role=' + role + '[name="' + text.replace(/"/g, '\\\\"') + '"]';
    else selector = cssPath(el);
    return {
      control: tag === 'button' && !el.form ? 'button'
        : tag !== 'input' || !['text','search'].includes(el.type) || el.readOnly ||
            (el.autocomplete && el.autocomplete !== 'off') ? 'unsupported'
        : !el.form ? 'input'
        : el.form.method === 'get' && new URL(el.form.action, location.href).origin === location.origin &&
          !el.form.querySelector('input[type=password],input[type=file]') ? 'search-form' : 'unsupported',
      tag, type, text, selector, role, readOnly: !!el.readOnly,
      href: tag === 'a' ? el.href : null,
      inForm: !!el.closest('form'),
      options: tag === 'select' ? Array.from(el.options).map((o) => o.value) : [],
    };
  });
})()`;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'x';
}

function pageKey(url: string): string {
  const u = new URL(url);
  // A '#/route' fragment is a distinct client-routed page; plain anchors stay collapsed.
  if (!u.hash.startsWith('#/')) u.hash = '';
  return u.href;
}

/**
 * Text/search inputs are the controls most likely to drive an observable request or visible change, so a
 * limited action budget is spent on them before buttons and selects. Stable: DOM order breaks ties.
 */
export function rankCandidates<T extends { tag: string; type?: string }>(candidates: readonly T[]): T[] {
  const weight = (c: T): number => (c.tag === 'textarea' || (c.tag === 'input' && ['', 'text', 'search'].includes(c.type ?? ''))) ? 0 : 1;
  return candidates.map((c, i) => [c, i] as const).sort((a, b) => weight(a[0]) - weight(b[0]) || a[1] - b[1]).map(([c]) => c);
}

function classify(c: Candidate): { kind: ActionKind; sampleValues?: [string, string] } | undefined {
  if (c.tag === 'a') return { kind: 'link' };
  if (c.tag === 'textarea') return { kind: 'input', sampleValues: ['re', 'react'] };
  if (c.tag === 'select') {
    const [a, b] = c.options;
    return a !== undefined && b !== undefined ? { kind: 'input', sampleValues: [a, b] } : undefined;
  }
  if (c.tag === 'input') {
    const t = c.type;
    if (t === 'submit' || t === 'button') return { kind: c.inForm ? 'submit' : 'click' };
    if (t === '' || t === 'text' || t === 'search') return { kind: 'input', sampleValues: ['re', 'react'] };
    if (t === 'email') return { kind: 'input', sampleValues: ['a@example.com', 'test@example.com'] };
    if (t === 'number') return { kind: 'input', sampleValues: ['1', '12'] };
    return undefined; // password, hidden, checkbox, radio, file, ...
  }
  return { kind: c.inForm && c.type !== 'button' ? 'submit' : 'click' };
}

/** Wait until no fetch/xhr is in flight and nothing new started, capped at maxMs. */
async function settle(inflight: () => number, maxMs: number, started?: { count: () => number; withinMs: number }): Promise<void> {
  const begin = Date.now();
  const deadline = begin + maxMs;
  await sleep(150);
  // shortcut: waits up to withinMs for a debounced input to send a request; longer debounces are still missed.
  while (started && started.count() === 0 && Date.now() - begin < started.withinMs) await sleep(50);
  while (Date.now() < deadline && inflight() > 0) await sleep(50);
  await sleep(100);
}

async function performAction(page: Page, c: Candidate, values: [string, string] | undefined): Promise<void> {
  const loc = page.locator(c.selector).first();
  if (c.tag === 'select' && values) {
    await loc.selectOption(values[1], { timeout: 3000 });
  } else if (values) {
    await loc.click({ timeout: 3000 });
    await loc.pressSequentially(values[1], { delay: 20, timeout: 3000 });
  } else {
    await loc.click({ timeout: 3000 });
  }
}

function summarize(requests: Seen[]): Pick<ExploredAction, 'async' | 'overlapping' | 'httpMethod' | 'requestUrlPattern'> {
  if (requests.length === 0) return { async: false };
  const end = Math.max(...requests.map((r) => r.end ?? r.start));
  let overlapping = false;
  for (let i = 0; i < requests.length && !overlapping; i += 1) {
    for (let j = i + 1; j < requests.length; j += 1) {
      const a = requests[i];
      const b = requests[j];
      if (a && b && b.start < (a.end ?? end) && a.start < (b.end ?? end)) {
        overlapping = true;
        break;
      }
    }
  }
  const primary = requests.find((r) => r.method !== 'GET') ?? requests[0];
  const out: ReturnType<typeof summarize> = { async: true, overlapping };
  if (primary) {
    if (METHODS.includes(primary.method)) out.httpMethod = primary.method as HttpMethod;
    out.requestUrlPattern = new URL(primary.url).pathname;
  }
  return out;
}

export async function explore(
  browser: Browser,
  startUrl: string,
  options: ExploreOptions = {},
): Promise<ExploreResult> {
  const maxDepth = options.maxDepth ?? 3;
  const maxActions = options.maxActions ?? 50;
  const allowMutations = options.allowMutations ?? false;
  const deadline = Date.now() + (options.maxTimeMs ?? 120_000);
  const log = options.log ?? (() => undefined);
  const origin = new URL(startUrl).origin;

  const dependent = options.dependent && /^http:\/\/127\.0\.0\.1:/.test(origin) &&
    !allowMutations && !options.allowDestructive;
  const context: BrowserContext = await newContext(browser, options.storageState);
  let activeBlockedRecorder: ((method: string, url: string) => void) | undefined;

  // Scope + read-only safety lock across navigations, redirects, subresources, forms, and fetch/XHR.
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (/^https?:\/\//i.test(url) && !isInScope(url, origin)) {
      await route.abort('blockedbyclient').catch(() => undefined);
      return;
    }
    if (!allowMutations && !isReadOnlyMethod(req.method())) {
      const rt = req.resourceType();
      if (rt === 'document') {
        activeBlockedRecorder?.(req.method(), url);
      }
      await route.abort('blockedbyclient').catch(() => undefined);
      return;
    }
    const rt = req.resourceType();
    if ((rt === 'fetch' || rt === 'xhr') && /^https?:\/\//i.test(url)) {
      let res;
      try {
        res = await route.fetch({ maxRedirects: 0 });
        const location = res.headers()['location'];
        if (res.status() >= 300 && res.status() < 400 && location) {
          const resolved = new URL(location, url).href;
          if (!isInScope(resolved, origin)) {
            await route.abort('blockedbyclient').catch(() => undefined);
            return;
          }
        }
        await route.fulfill({ response: res }).catch(() => undefined);
        return;
      } catch {
        await route.abort('failed').catch(() => undefined);
        return;
      } finally {
        await res?.dispose().catch(() => undefined);
      }
    }
    await route.continue().catch(() => undefined);
  });

  await installWebSocketGuard(context, origin, allowMutations);

  const actions: ExploredAction[] = [];
  const pages = new Set<string>();
  let failedPages = 0;
  const seenActions = new Set<string>();
  const visited = new Set<string>();
  const queue: Array<{ url: string; depth: number }> = [{ url: startUrl, depth: 0 }];
  for (const s of options.seedUrls ?? []) if (isInScope(s, origin)) queue.push({ url: s, depth: 0 });
  let tried = 0;

  const openPage = async (url: string): Promise<Page> => {
    const page = await context.newPage();
    page.on('dialog', (d) => void d.dismiss());
    await page.goto(url, { waitUntil: 'load', timeout: 15_000 });
    await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => undefined);
    return page;
  };

  try {
    while (queue.length > 0 && Date.now() < deadline) {
      const next = queue.shift();
      if (!next) break;
      const key = pageKey(next.url);
      if (visited.has(key)) continue;
      visited.add(key);
      log(`page ${next.url} (depth ${next.depth})`);

      let candidates: Candidate[];
      let pageUrl: string;
      const probe = await openPage(next.url).catch(() => undefined);
      if (!probe) { failedPages++; continue; }
      try {
        pageUrl = probe.url();
        candidates = await probe.evaluate<Candidate[]>(COLLECT_SCRIPT);
      } finally {
        await probe.close();
      }
      if (!isInScope(pageUrl, origin)) continue;

      pages.add(pageUrl);
      for (const c of rankCandidates(candidates)) {
        if (Date.now() >= deadline) break;
        const cls = dependent && c.readOnly && c.tag === 'input' && ['','text','search'].includes(c.type)
          ? {kind:'click' as const, sampleValues: undefined} : classify(c);
        if (!cls) continue;
        if (!options.allowDestructive && isDestructive(c.text)) {
          log(`skip destructive: ${c.text}`);
          continue;
        }
        const dedupe = `${pageKey(pageUrl)}|${c.selector}`;
        if (seenActions.has(dedupe)) continue;
        seenActions.add(dedupe);

        const base = {
          id: `act-${actions.length + 1}-${slug(c.text || c.selector)}`,
          pageUrl,
          selector: c.selector,
          label: c.text || c.selector,
          kind: cls.kind,
        };

        if (cls.kind === 'link') {
          if (!c.href || !/^https?:/.test(c.href) || !isInScope(c.href, origin)) continue;
          actions.push({ ...base, async: false, targetUrl: c.href });
          if (next.depth < maxDepth) queue.push({ url: c.href, depth: next.depth + 1 });
          continue;
        }

        const prefix = c.prefix ?? [];
        if (tried + prefix.length >= maxActions) continue;
        tried += 1 + prefix.length;

        const seen: Seen[] = [];
        let observation: ExploredAction['observation'];
        let page: Page | undefined;
        try {
          page = await openPage(next.url);
          for (const prior of prefix) {
            await page.locator(prior.selector ?? '').waitFor({state:'visible',timeout:2000});
            const live = (await page.evaluate<Candidate[]>(COLLECT_SCRIPT)).find(x=>x.selector===prior.selector);
            if (!live || live.inForm || isDestructive(live.text) || live.text !== prior.label ||
              (prior.action === 'input' ? !['text','search',''].includes(live.type) :
                live.tag !== 'button' && !live.readOnly)) throw new Error('Prerequisite changed');
            const loc = page.locator(live.selector);
            await loc.click({timeout:2000});
            if (prior.action === 'input') await loc.fill(prior.value ?? '',{timeout:2000});
          }
          if (prefix.length) {
            const target = page.locator(c.selector);
            await target.waitFor({state:'visible',timeout:2000});
            const live = (await page.evaluate<Candidate[]>(COLLECT_SCRIPT)).find(x=>x.selector===c.selector);
            if (!live || live.inForm || live.type !== c.type || live.tag !== c.tag || live.text !== c.text ||
                isDestructive(live.text)) throw new Error('Dependent control changed');
          }
          // Compare locally and discard the page text. A change is only a review signal.
          const before = await page.evaluate<string>('document.body.innerText');
          const t0 = Date.now();
          const open = new Map<object, Seen>();
          activeBlockedRecorder = (method, url) => {
            const now = Date.now() - t0;
            seen.push({ method, url, start: now, end: now });
          };
          page.on('request', (r) => {
            if (r.resourceType() !== 'fetch' && r.resourceType() !== 'xhr') return;
            const s: Seen = { method: r.method(), url: r.url(), start: Date.now() - t0 };
            open.set(r, s);
            seen.push(s);
          });
          const done = (r: object): void => {
            const s = open.get(r);
            if (s) {
              s.end = Date.now() - t0;
              open.delete(r);
            }
          };
          page.on('requestfinished', done);
          page.on('requestfailed', done);
          await performAction(page, c, cls.sampleValues);
          await settle(() => open.size, 2000, cls.kind === 'input' ? { count: () => seen.length, withinMs: 900 } : undefined);
          observation = {
            control: c.control, requests: seen.length, navigated: page.url() !== pageUrl,
            textChanged: before !== await page.evaluate<string>('document.body.innerText'),
          };
          if (dependent && prefix.length < 3 && !c.inForm && page.url() === pageUrl &&
              (c.tag === 'button' || (c.tag === 'input' && ['','text','search'].includes(c.type))) &&
              seen.every(r=>r.method==='GET')) {
            const prior: JourneyStep = { action: cls.kind==='input'?'input':'click', selector:c.selector,
              label:c.text, httpMethod:'GET', actionId:base.id,
              ...(cls.sampleValues ? {value:cls.sampleValues[1],activateInput:true} : {}) };
            const live = await page.evaluate<Candidate[]>(COLLECT_SCRIPT);
            for (const child of live) {
              if (child.inForm || !/^#[a-zA-Z][\w-]*$/.test(child.selector) ||
                  !['button','input'].includes(child.tag) || candidates.some(x=>x.selector===child.selector)) continue;
              candidates.push({...child,prefix:[...prefix,prior]});
            }
          }
        } catch (err) {
          if (prefix.length) continue;
          log(`action failed (${c.selector}): ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          activeBlockedRecorder = undefined;
          await page?.close();
        }

        const inScope = seen.filter((r) => isInScope(r.url, origin));
        const action: ExploredAction = { ...base, ...summarize(inScope), observation,
          probeStatus: observation ? 'completed' : 'failed' };
        if (prefix.length) action.prefix = prefix;
        if (cls.sampleValues && c.tag !== 'select') action.activateInput = true;
        if (cls.sampleValues) action.sampleValues = cls.sampleValues;
        actions.push(action);
        log(`${action.kind} ${action.selector} -> ${inScope.length} request(s)`);
      }
    }
  } finally {
    await context.close();
  }

  return { baseUrl: origin, loadedPages:pages.size,
    pages:[...pages].filter(url=>/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_/-]*$/.test(url)), failedPages, truncated:Date.now() >= deadline || tried >= maxActions, exploredAt: new Date().toISOString(), actions };
}
