import { mkdir } from 'node:fs/promises';
import { basename, relative, resolve, sep } from 'node:path';
import type { Browser, BrowserContext, Page, Route } from 'playwright';
import type {
  BrowserErrorEvent,
  DuplicateInteractionEvidence,
  ExecutionContext,
  ExecutionMetadata,
  ExecutionStatus,
  HangProbeResult,
  IsolationStatus,
  Journey,
  JourneyExecutor,
  JourneyStep,
  Perturbation,
  RequestEvent,
  RunResult,
} from '../contracts.js';
import {
  assignRequestIdentities,
  fingerprintRequestBody,
} from '../detect/requestIdentity.js';
import { installWebSocketGuard, newContext } from './browser.js';
import type { Accessibility } from './accessibility.js';
import {
  createLimiter,
  isDestructive,
  isInScope,
  isReadOnlyMethod,
  type Limiter,
} from './scope.js';

export interface RunnerOptions {
  accessibility?: Accessibility;
  trace?: {saved:boolean};
  queryPair?: { parameter:string; epoch?:number; firstStep:number; path:string; values:[string,string] };
  guidedOutcome?: { path:string; visibleOnly?:boolean; also?:{selector:string;text:string}; previousText?:string; failureNotText?:string; selector: string; text: string; readOnlySearchForm?: boolean };
  browser: Browser;
  /** Verified origin. Out-of-scope requests are blocked before reaching external origins. */
  origin: string;
  /** Directory for screenshots (written to <outDir>/screenshots). */
  outDir: string;
  /** Shared rate limiter for scanner-added requests. A fresh per-run duplicate cap is applied on top. */
  limiter?: Limiter;
  /**
   * Default false (read-only): non-GET/HEAD/OPTIONS requests are blocked before reaching the backend
   * and reset endpoints are NOT called automatically.
   */
  allowMutations?: boolean;
  /**
   * When true (default when allowMutations is true), a mutating run fails closed if reset is
   * missing or returns a non-2xx response (when concurrency === 1).
   */
  requireResetForMutations?: boolean;
  /** Same-origin POST endpoint that resets a disposable backend before mutating runs. null disables. */
  resetUrl?: string | null;
  /** GET paths whose JSON bodies are recorded as RunResult.apiState. Defaults to []. */
  apiProbes?: string[];
  /** Per-run budget when the caller gives no timeoutMs. */
  defaultTimeoutMs?: number;
  /** How long a reorder/hang/navigate-away waits for an expected request to show up after the steps finish. */
  stallMs?: number;
  /** After a `fail: timeout`, how long to let the app's own timeout/error handling run before snapshotting (default 3000). */
  timeoutObserveMs?: number;
  /**
   * Runs executed at the same time (default 1). Backend reset is only safe when runs are serialized,
   * so with concurrency > 1 the reset is skipped and runs report isolationStatus 'shared'
   * (B then downgrades duplicate findings to suspected). Use >1 only with per-run isolated backends.
   */
  concurrency?: number;
  /** Playwright storageState file so every run starts logged in. */
  storageState?: string;
  /** Retries after an infrastructure crash (default 1). */
  crashRetries?: number;
}

const NETWORK_CONSOLE_PATTERN =
  /Failed to load resource|net::ERR_|ERR_FAILED|ERR_ABORTED|status of [45]\d\d/i;

function tag(p: Perturbation): string {
  switch (p.kind) {
    case 'none':
      return 'baseline';
    case 'reorder':
      return `reorder-${p.deliveryOrder.join('-')}`;
    case 'fail':
      return `fail-${p.requestIndex}-${p.mode}`;
    case 'duplicate':
      return `dup-${p.stepIndex}`;
    case 'hang':
      return `hang-${p.requestIndex}`;
    case 'navigate-away':
      return `nav-${p.requestIndex}`;
  }
}

/** Runs in the page after the screenshot: strips noise, marks non-rendered elements `hidden`. */
const SNAPSHOT_SCRIPT = `(() => {
  const body = document.body;
  if (!body) return { text: '', html: '' };
  const text = (body.innerText || '').replace(/[ \\t]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();
  body.querySelectorAll('*').forEach((el) => {
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ visibilityProperty: true })) {
      el.setAttribute('hidden', '');
    }
  });
  body.querySelectorAll('script, style, noscript').forEach((el) => el.remove());
  body.querySelectorAll('[style]').forEach((el) => el.removeAttribute('style'));
  return { text, html: body.outerHTML };
})()`;

interface Held {
  route: Route;
  respond: () => Promise<boolean>;
}

class RunState {
  readonly t0 = Date.now();
  readonly timeline: RequestEvent[] = [];
  readonly consoleErrors: string[] = [];
  readonly browserErrors: BrowserErrorEvent[] = [];
  readonly held = new Map<number, Held>();
  readonly observedOrder: number[] = [];
  readonly unmatchedRequests: string[] = [];
  readonly hungRoutes: Route[] = [];
  readonly duplicateLimiter = createLimiter({ maxDuplicatesPerAction: 1 });
  private lastDeliveredAt = -1;
  counter = 0;
  inflight = 0;
  currentStep = 0;
  stepsDoneAt: number | undefined;
  lastArrivalAt = 0;
  failTargetSeen = false;
  failTargetApplied = false;
  failTargetDone = false;
  hangSeenAt: number | undefined;
  hungShot = false;
  navHeld: Held | undefined;
  duplicateInteraction: DuplicateInteractionEvidence | undefined;
  unauthorizedMutationBlocked = false;
  appCrashed = false;
  aborted = false;
  cancelled = false;
  timedOut = false;

  now(): number {
    return Date.now() - this.t0;
  }

  isAborted(): boolean {
    return this.aborted;
  }

  /** Monotonic release timestamp so consecutive pump() deliveries never tie on 1ms boundaries. */
  nextDeliveredAt(minSentAt: number): number {
    const candidate = Math.max(this.now(), minSentAt, this.lastDeliveredAt + 1);
    this.lastDeliveredAt = candidate;
    return candidate;
  }
}

function sleepAbortable(ms: number, st: RunState, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || st.aborted || signal?.aborted) return Promise.resolve();
  return new Promise((resolvePromise) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolvePromise();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolvePromise();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isMutatingJourneyOrPerturbation(journey: Journey, perturbation: Perturbation): boolean {
  if (perturbation.kind === 'duplicate') return true;
  return journey.steps.some(
    (step) => step.httpMethod !== undefined && !isReadOnlyMethod(step.httpMethod),
  );
}

export function createRunner(options: RunnerOptions): JourneyExecutor {
  const origin = new URL(options.origin).origin;
  const pair = options.queryPair;
  const sharedLimiter = options.limiter ?? createLimiter();
  const allowMutations = options.allowMutations ?? false;
  const requireResetForMutations = options.requireResetForMutations ?? allowMutations;
  const resetUrl = options.resetUrl ?? null;
  const apiProbes = options.apiProbes ?? [];
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 15_000;
  const stallMs = options.stallMs ?? 1500;
  const timeoutObserveMs = options.timeoutObserveMs ?? 3000;
  const concurrency = Math.max(1, options.concurrency ?? 1);
  const crashRetries = options.crashRetries ?? 1;
  let runCounter = 0;
  let traceAttempted = false;

  async function acquireExtra(st: RunState, signal?: AbortSignal): Promise<boolean> {
    while (!sharedLimiter.tryExtraRequest()) {
      if (st.aborted || signal?.aborted) return false;
      await sleepAbortable(50, st, signal);
    }
    return !st.aborted && !signal?.aborted;
  }

  async function resetBackend(
    signal?: AbortSignal,
  ): Promise<{ isolationStatus: IsolationStatus; resetVerified: boolean; error?: string }> {
    if (!allowMutations) {
      return { isolationStatus: 'unknown', resetVerified: false };
    }
    if (concurrency > 1) {
      return { isolationStatus: 'shared', resetVerified: false };
    }
    if (resetUrl === null) {
      return {
        isolationStatus: 'unknown',
        resetVerified: false,
        error: 'No reset endpoint configured for mutating execution',
      };
    }
    if (!isInScope(resetUrl, origin)) {
      return {
        isolationStatus: 'unknown',
        resetVerified: false,
        error: `Reset URL "${resetUrl}" is outside verified origin ${origin}`,
      };
    }
    try {
      const timeoutSignal = AbortSignal.timeout(3000);
      const combinedSignal = signal
        ? AbortSignal.any([timeoutSignal, signal])
        : timeoutSignal;
      const res = await fetch(resetUrl, {
        method: 'POST',
        redirect: 'manual',
        signal: combinedSignal,
      });
      if (res.status >= 300 && res.status < 400) {
        return {
          isolationStatus: 'unknown',
          resetVerified: false,
          error: `Reset endpoint returned redirect HTTP ${res.status} (redirects blocked by same-origin policy)`,
        };
      }
      if (res.ok) {
        return { isolationStatus: 'isolated', resetVerified: true };
      }
      return {
        isolationStatus: 'unknown',
        resetVerified: false,
        error: `Reset endpoint returned HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        isolationStatus: 'unknown',
        resetVerified: false,
        error: `Reset endpoint request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async function installRoutes(
    context: BrowserContext,
    st: RunState,
    p: Perturbation,
    notes: Record<string, unknown>,
  ): Promise<void> {
    const reorderSet = p.kind === 'reorder' ? new Set(p.deliveryOrder) : new Set<number>();
    const reorderIdentityMap = new Map<string, number>();
    if (
      p.kind === 'reorder' &&
      p.deliveryIdentities &&
      p.deliveryIdentities.length === p.deliveryOrder.length
    ) {
      for (let i = 0; i < p.deliveryOrder.length; i += 1) {
        const idKey = p.deliveryIdentities[i];
        const logicalIdx = p.deliveryOrder[i];
        if (idKey !== undefined && logicalIdx !== undefined) {
          reorderIdentityMap.set(idKey, logicalIdx);
        }
      }
    }

    await installWebSocketGuard(context, origin, allowMutations);

    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = req.url();
      const method = req.method().toUpperCase();

      if (/^https?:\/\//i.test(url) && !isInScope(url, origin)) {
        await route.abort('blockedbyclient').catch(() => undefined);
        return;
      }

      if (!allowMutations && !isReadOnlyMethod(method)) {
        st.unauthorizedMutationBlocked = true;
        notes.blockedUnauthorizedMutation = `${method} ${url}`;
        await route.abort('blockedbyclient').catch(() => undefined);
        return;
      }

      const rt = req.resourceType();
      if (rt !== 'fetch' && rt !== 'xhr') {
        await route.continue().catch(() => undefined);
        return;
      }

      // Index is assigned synchronously, in dispatch order.
      const index = st.counter++;
      const step = st.currentStep;
      const body = req.postData();
      const sentAt = st.now();
      const ev: RequestEvent = {
        index,
        method,
        url,
        sentAt,
        deliveredAt: sentAt,
        ...(step >= 0 ? {stepIndex: step} : {}),
        completed: false,
      };
      if (body !== null && body.length > 0) {
        const fp = fingerprintRequestBody(body);
        if (fp) ev.requestBodyFingerprint = fp;
      }
      st.timeline.push(ev);
      const identities = assignRequestIdentities(st.timeline);
      const identity = identities[identities.length - 1];
      if (identity) ev.identity = identity;
      st.lastArrivalAt = sentAt;

      const matchesTarget = (targetIndex: number, targetIdentityKey?: string): boolean => {
        if (targetIdentityKey !== undefined && identity !== undefined) {
          return identity.key === targetIdentityKey;
        }
        return index === targetIndex;
      };

      const deliver = async (
        respond: () => Promise<void>,
        status?: number,
        markCompleted = true,
      ): Promise<boolean> => {
        try {
          await respond();
          ev.deliveredAt = st.nextDeliveredAt(ev.sentAt);
          if (status !== undefined) ev.status = status;
          ev.completed = markCompleted;
          return true;
        } catch (err) {
          notes.routeDeliveryError =
            err instanceof Error ? err.message.split('\n')[0] : String(err);
          ev.completed = false;
          return false;
        }
      };

      try {
        if (p.kind === 'fail' && matchesTarget(p.requestIndex, p.requestIdentityKey)) {
          st.failTargetSeen = true;
          try {
            if (p.mode === 'timeout') {
              ev.failedMode = 'timeout';
              ev.status = 0;
              ev.completed = false;
              st.hungRoutes.push(route); // held until run ends
              st.failTargetApplied = true;
            } else if (p.mode === 'abort') {
              const ok = await deliver(() => route.abort('failed'), 0, false);
              if (ok) {
                ev.failedMode = 'abort';
                st.failTargetApplied = true;
              }
            } else if (p.mode === '500') {
              const ok = await deliver(
                () =>
                  route.fulfill({
                    status: 500,
                    contentType: 'application/json',
                    body: '{"error":"injected"}',
                  }),
                500,
                true,
              );
              if (ok) {
                ev.failedMode = '500';
                st.failTargetApplied = true;
              }
            } else {
              const ok = await deliver(
                () =>
                  route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: '{bad json',
                  }),
                200,
                true,
              );
              if (ok) {
                ev.failedMode = 'malformed';
                st.failTargetApplied = true;
              }
            }
          } finally {
            st.failTargetDone = true;
          }
          return;
        }

        if (p.kind === 'hang' && matchesTarget(p.requestIndex, p.requestIdentityKey)) {
          st.hangSeenAt = st.now();
          st.hungRoutes.push(route);
          return;
        }

        st.inflight += 1;
        let response;
        try {
          response = await route.fetch({ maxRedirects: 0 });
        } catch {
          st.inflight -= 1;
          const ok = await deliver(() => route.abort('failed'), 0, false);
          if (ok) ev.failedMode = 'abort';
          return;
        }

        const location = response.headers()['location'];
        if (response.status() >= 300 && response.status() < 400 && location) {
          const resolved = new URL(location, url).href;
          if (!isInScope(resolved, origin)) {
            st.inflight -= 1;
            await deliver(() => route.abort('blockedbyclient'), 0, false);
            return;
          }
        }

        const respond = async (): Promise<void> => {
          try {
            await route.fulfill({ response });
          } finally {
            await response.dispose().catch(() => undefined);
          }
        };
        const status = response.status();
        // Apply identical network latency to both real GETs in the forward control.
        // Dispatch times and delivery times remain measured by the host.
        if (pair && p.kind === 'none' && step >= pair.firstStep &&
            method === 'GET' && new URL(url).pathname === pair.path) {
          await sleepAbortable(1250,st);
          if (st.isAborted()) return;
        }

        if (p.kind === 'navigate-away' && matchesTarget(p.requestIndex, p.requestIdentityKey)) {
          st.inflight -= 1;
          st.navHeld = {
            route,
            respond: () => deliver(respond, status, true),
          };
          return;
        }

        if (p.kind === 'reorder') {
          let matchedReorderIndex: number | undefined;
          if (reorderIdentityMap.size > 0 && identity !== undefined) {
            matchedReorderIndex = reorderIdentityMap.get(identity.key);
          } else if (reorderSet.has(index)) {
            matchedReorderIndex = index;
          }

          if (matchedReorderIndex !== undefined) {
            const slot = matchedReorderIndex;
            st.inflight -= 1;
            st.held.set(slot, {
              route,
              respond: async () => {
                const ok = await deliver(respond, status, true);
                if (ok) st.observedOrder.push(slot);
                return ok;
              },
            });
            st.lastArrivalAt = st.now();
            return;
          }

          if (identity) {
            st.unmatchedRequests.push(identity.key);
          }
        }

        await deliver(respond, status, true);
        st.inflight -= 1;
      } catch {
        // page or context closed mid-flight; event remains incomplete
      }
    });
  }

  /** Releases held responses in exact `order`, waiting for each to arrive. Returns missing indices. */
  async function pump(st: RunState, order: number[], signal?: AbortSignal, beforeLast?: () => Promise<void>): Promise<number[]> {
    for (let i = 0; i < order.length; i += 1) {
      const target = order[i] as number;
      for (;;) {
        const h = st.held.get(target);
        if (h) {
          st.held.delete(target);
          await h.respond();
          if (beforeLast && i === order.length - 2) await beforeLast();
          break;
        }
        const quietSince = Math.max(st.stepsDoneAt ?? Number.POSITIVE_INFINITY, st.lastArrivalAt);
        if (st.aborted || signal?.aborted || (st.stepsDoneAt !== undefined && st.now() - quietSince > stallMs)) {
          for (const [idx, held] of [...st.held.entries()].sort((a, b) => a[0] - b[0])) {
            st.held.delete(idx);
            await held.respond();
          }
          return order.slice(i);
        }
        await sleepAbortable(10, st, signal);
      }
    }
    return [];
  }

  async function doStep(
    page: Page,
    step: JourneyStep,
    index: number,
    p: Perturbation,
    notes: Record<string, unknown>,
    st: RunState,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (step.delayMs && step.delayMs > 0) await sleepAbortable(step.delayMs, st, signal);
    if (st.aborted || signal?.aborted) return false;
    const opt = { timeout: 5000 };
    let duplicated = false;
    switch (step.action) {
      case 'goto':
      case 'navigate':
        await page.goto(step.url ?? page.url(), { waitUntil: 'load', timeout: 10_000 });
        break;
      case 'wait':
        break;
      case 'input': {
        const matches = page.locator(step.selector ?? 'input');
        const loc = step.activateInput ? matches : matches.first();
        const isSelect =
          (await loc.evaluate<string, undefined>('(el) => el.tagName.toLowerCase()', undefined, opt)) === 'select';
        if (isSelect) await loc.selectOption(step.value ?? '', opt);
        else {
          if (step.activateInput) {
            if (await loc.count() !== 1) throw new Error('Missing or ambiguous input');
            await loc.click(opt);
            if (!(await loc.evaluate((el: { ownerDocument: { activeElement: unknown } }) =>
              el === el.ownerDocument.activeElement, undefined, opt))) {
              throw new Error('Input focus moved after activation');
            }
          }
          await loc.fill(step.value ?? '', opt);
        }
        break;
      }
      case 'click': {
        const loc = page.locator(step.selector ?? 'body').first();
        if (p.kind === 'duplicate' && p.stepIndex === index) {
          const key = step.actionId ?? `step-${index}`;
          if (st.duplicateLimiter.tryDuplicate(key) && (await acquireExtra(st, signal))) {
            const first = loc.click({ ...opt });
            await sleepAbortable(p.delayMs ?? 30, st, signal);
            const disabledBeforeSecond = await loc.isDisabled().catch(() => false);
            if (disabledBeforeSecond) {
              await first;
              st.duplicateInteraction = {
                stepIndex: index,
                attemptsExecuted: 1,
                suppressedByClientUi: true,
              };
              notes.duplicateSecondClick = 'second-click-blocked';
              duplicated = true;
            } else {
              const second = loc.click({ timeout: 3000 }).then(
                () => 'clicked' as const,
                () => 'second-click-blocked' as const,
              );
              await first;
              const outcome = await second;
              notes.duplicateSecondClick = outcome;
              if (outcome === 'clicked') {
                st.duplicateInteraction = {
                  stepIndex: index,
                  attemptsExecuted: 2,
                  suppressedByClientUi: false,
                };
              } else {
                const disabledAfter = await loc.isDisabled().catch(() => false);
                st.duplicateInteraction = {
                  stepIndex: index,
                  attemptsExecuted: 1,
                  suppressedByClientUi: disabledAfter,
                };
              }
              duplicated = true;
            }
          }
        } else {
          await loc.click({ ...opt });
        }
        break;
      }
    }
    if (p.kind === 'duplicate' && p.stepIndex === index) notes.duplicateApplied = duplicated;
    st.lastArrivalAt = st.now();
    return duplicated;
  }

  async function settle(st: RunState, maxMs: number, signal?: AbortSignal, started?: { since: number; withinMs: number }): Promise<void> {
    const begin = Date.now();
    const end = begin + maxMs;
    await sleepAbortable(150, st, signal);
    // A typed input may send its request after a debounce delay; wait (bounded) for one to start. Same limit as the explorer.
    while (started && !st.aborted && !signal?.aborted && st.counter === started.since && Date.now() - begin < started.withinMs) {
      await sleepAbortable(50, st, signal);
    }
    while (!st.aborted && !signal?.aborted && Date.now() < end && st.inflight > 0) {
      await sleepAbortable(50, st, signal);
    }
    await sleepAbortable(100, st, signal);
  }

  async function probeHang(
    page: Page,
    st: RunState,
    thresholdMs: number,
    signal?: AbortSignal,
  ): Promise<HangProbeResult> {
    const started = st.hangSeenAt ?? st.now();
    const attempted: Array<'cancel' | 'back' | 'link'> = [];
    let cancelResponded = false;
    let backResponded = false;
    let linkResponded = false;
    const domOf = async (): Promise<string> => page.content().catch(() => '');

    const cancel = page.getByRole('button', { name: /cancel|stop|abort/i }).first();
    if (!st.aborted && (await cancel.isVisible().catch(() => false))) {
      attempted.push('cancel');
      const before = await domOf();
      const urlBefore = page.url();
      await cancel.click({ timeout: 1500 }).catch(() => undefined);
      await sleepAbortable(300, st, signal);
      cancelResponded = (await domOf()) !== before || page.url() !== urlBefore;
    }

    const links = await page
      .locator('a[href]')
      .evaluateAll((as) => as.map((a) => (a as unknown as { href: string }).href))
      .catch(() => [] as string[]);
    const here = page.url();
    const link = links.find(
      (h) => /^https?:/.test(h) && isInScope(h, origin) && h.split('#')[0] !== here.split('#')[0],
    );
    const historyBefore = await page.evaluate('history.length').catch(() => 1);
    if (!st.aborted && link) {
      attempted.push('link');
      await page.goto(link, { timeout: 4000, waitUntil: 'commit' }).then(
        () => {
          linkResponded = true;
        },
        () => undefined,
      );
    }

    if (!st.aborted && (Number(historyBefore) > 1 || link)) {
      attempted.push('back');
      const urlBefore = page.url();
      await page.goBack({ timeout: 3000, waitUntil: 'commit' }).catch(() => null);
      backResponded = page.url() !== urlBefore;
    }

    // A timer can wake just before the deadline. Count only observed time.
    let elapsedMs = st.now() - started;
    while (elapsedMs < thresholdMs && !st.aborted && !signal?.aborted) {
      await sleepAbortable(thresholdMs - elapsedMs, st, signal);
      elapsedMs = st.now() - started;
    }

    return {
      cancelResponded,
      backResponded,
      linkResponded,
      elapsedMs,
      attemptedControls: attempted,
    };
  }

  const runOnce: JourneyExecutor = async (
    journey: Journey,
    perturbation: Perturbation,
    ctx?: ExecutionContext,
  ): Promise<RunResult> => {
    const st = new RunState();
    runCounter += 1;
    const budgetMs = ctx?.timeoutMs ?? defaultTimeoutMs;
    const shotDir = resolve(options.outDir, 'screenshots');
    const screenshotPath = resolve(shotDir, `${journey.id}-${tag(perturbation)}-${runCounter}.png`);
    const notes: Record<string, unknown> = {};

    let status: ExecutionStatus = 'ok';
    let failureReason: string | undefined;
    let replayCompleted = false;
    let hangProbe: HangProbeResult | undefined;
    let missing: string[] = [];
    let applied = perturbation.kind === 'none';
    let isolationStatus: IsolationStatus = 'unknown';
    let resetVerified = false;
    let cleanupAcknowledged = false;
    let context: BrowserContext | undefined;
    let tracing = false;
    let finalUrl = journey.pageUrl;
    let visibleText = '';
    let domHtml = '';
    const apiState: Record<string, unknown> = {};

    const relativeShotPath = relative(process.cwd(), screenshotPath).split(sep).join('/');

    // Fast-path cancellation before allocating any browser context.
    if (ctx?.signal?.aborted) {
      st.cancelled = true;
      st.aborted = true;
      return {
        journeyId: journey.id,
        perturbation,
        finalUrl,
        visibleText: '',
        domHtml: '',
        apiState: {},
        consoleErrors: [],
        browserErrors: [],
        requestTimeline: [],
        screenshotPath: relativeShotPath,
        durationMs: st.now(),
        execution: {
          status: 'cancelled',
          replayCompleted: false,
          perturbationApplied: false,
          timedOut: false,
          cancelled: true,
          underlyingCancelled: true,
          cleanupAcknowledged: true,
          isolationStatus: 'unknown',
          resetVerified: false,
          failureReason: 'Execution cancelled before browser context allocation',
          diagnostics: { runIndex: runCounter },
        },
      };
    }

    // Fail closed if a reset URL was configured outside the verified origin.
    if (resetUrl !== null && !isInScope(resetUrl, origin)) {
      return {
        journeyId: journey.id,
        perturbation,
        finalUrl,
        visibleText: '',
        domHtml: '',
        apiState: {},
        consoleErrors: [],
        browserErrors: [],
        requestTimeline: [],
        screenshotPath: relativeShotPath,
        durationMs: st.now(),
        execution: {
          status: 'replay-failed',
          replayCompleted: false,
          perturbationApplied: false,
          timedOut: false,
          cancelled: false,
          underlyingCancelled: false,
          cleanupAcknowledged: true,
          isolationStatus: 'unknown',
          resetVerified: false,
          failureReason: `Reset URL "${resetUrl}" is outside verified origin ${origin}`,
          diagnostics: { runIndex: runCounter },
        },
      };
    }

    const mutating = isMutatingJourneyOrPerturbation(journey, perturbation);
    if (mutating && !allowMutations) {
      return {
        journeyId: journey.id,
        perturbation,
        finalUrl,
        visibleText: '',
        domHtml: '',
        apiState: {},
        consoleErrors: [],
        browserErrors: [],
        requestTimeline: [],
        screenshotPath: relativeShotPath,
        durationMs: st.now(),
        execution: {
          status: 'replay-failed',
          replayCompleted: false,
          perturbationApplied: false,
          timedOut: false,
          cancelled: false,
          underlyingCancelled: false,
          cleanupAcknowledged: true,
          isolationStatus: 'unknown',
          resetVerified: false,
          failureReason: 'Mutating journey/perturbation blocked because runner is in read-only mode',
          diagnostics: { runIndex: runCounter },
        },
      };
    }

    const onAbort = (): void => {
      st.cancelled = true;
      st.aborted = true;
    };

    try {
      const resetOutcome = await resetBackend(ctx?.signal);
      isolationStatus = resetOutcome.isolationStatus;
      resetVerified = resetOutcome.resetVerified;
      if (resetOutcome.error) notes.resetError = resetOutcome.error;

      // Fail closed for ANY run when mutations are enabled and reset prerequisites failed,
      // preventing unannotated mutating steps from reaching the backend without a verified reset.
      if (allowMutations && requireResetForMutations && concurrency === 1 && !resetVerified) {
        return {
          journeyId: journey.id,
          perturbation,
          finalUrl,
          visibleText: '',
          domHtml: '',
          apiState: {},
          consoleErrors: [],
          browserErrors: [],
          requestTimeline: [],
          screenshotPath: relativeShotPath,
          durationMs: st.now(),
          execution: {
            status: 'replay-failed',
            replayCompleted: false,
            perturbationApplied: false,
            timedOut: false,
            cancelled: false,
            underlyingCancelled: false,
            cleanupAcknowledged: true,
            isolationStatus,
            resetVerified: false,
            failureReason:
              resetOutcome.error ?? 'Backend reset failed; refusing to run mutating experiment',
            diagnostics: { ...notes, runIndex: runCounter },
          },
        };
      }

      if (ctx?.signal?.aborted) {
        st.cancelled = true;
        st.aborted = true;
      } else {
        await mkdir(shotDir, { recursive: true });
        context = await newContext(options.browser, options.storageState);
        ctx?.signal?.addEventListener('abort', onAbort, { once: true });
        if (ctx?.signal?.aborted) onAbort();
        if (options.trace && !traceAttempted && options.guidedOutcome && !allowMutations &&
            !st.aborted && perturbation.kind !== 'none') {
          traceAttempted = true;
          tracing = await context.tracing.start({snapshots:true,screenshots:true,sources:false})
            .then(() => true, () => false);
        }
        const pg = await context.newPage();
        pg.on('console', (m) => {
          if (m.type() === 'error') {
            const text = m.text();
            st.consoleErrors.push(text);
            st.browserErrors.push({
              kind: NETWORK_CONSOLE_PATTERN.test(text) ? 'network-error' : 'console-error',
              message: text,
            });
          }
        });
        pg.on('pageerror', (e) => {
          const msg = /^Uncaught/.test(e.message) ? e.message : `Uncaught ${e.name}: ${e.message}`;
          st.consoleErrors.push(msg);
          const isRejection =
            /unhandled.*rejection/i.test(e.message) || e.name === 'UnhandledRejection';
          const errEv: BrowserErrorEvent = {
            kind: isRejection ? 'unhandled-rejection' : 'page-error',
            message: e.message,
          };
          if (e.stack) errEv.stack = e.stack;
          st.browserErrors.push(errEv);
        });
        pg.on('crash', () => {
          st.appCrashed = true;
        });
        pg.on('dialog', (d) => void d.dismiss());
        await installRoutes(context, st, perturbation, notes);

        const order = perturbation.kind === 'reorder' ? perturbation.deliveryOrder : [];
        const captureLatest = async () => {
          const outcome = options.guidedOutcome;
          if (!pair || !outcome) return;
          const item = pg.locator(outcome.selector);
          const until = Date.now()+1400;
          while (!st.isAborted() && Date.now()<until) {
            if (await item.count()===1 && await item.isVisible() &&
                (await item.innerText({timeout:500})).trim()===outcome.text) {
              notes.latestBeforeEarlier = true;
              const path = screenshotPath.replace(/\.png$/, '-intermediate.png');
              await pg.screenshot({path,timeout:1000});
              notes.intermediate = relative(process.cwd(),path).split(sep).join('/');
              break;
            }
            await sleepAbortable(40,st,ctx?.signal);
          }
        };
        const pumpDone =
          perturbation.kind === 'reorder'
            ? pump(st, order, ctx?.signal, pair ? async () => {
                await captureLatest().catch(()=>{notes.latestBeforeEarlier=false;});
              } : undefined)
            : Promise.resolve<number[]>([]);

        const body = async (): Promise<void> => {
          const steps = journey.steps;
          const outcome = options.guidedOutcome;
          const matchesOutcome = async (expected = outcome?.text, selector = outcome?.selector) => {
            if (!selector) return false;
            const target = pg.locator(selector);
            return await target.count() === 1 && await target.isVisible() &&
              (await target.innerText({timeout:1000})).trim() === expected;
          };
          // Bootstrap requests must never compete with the first guided action for fault targeting.
          if (outcome) st.currentStep = -1;
          if (steps[0]?.action !== 'goto') {
            const response = await pg.goto(journey.pageUrl, { waitUntil: 'load', timeout: 10_000 });
            if (outcome?.visibleOnly && !steps.length && !response?.ok()) throw new Error('Page load failed');
          }
          if (pair || (outcome && steps.length === 1)) {
            await pg.waitForLoadState('networkidle',{timeout:3500});
          }
          let lastStepStart = 0;
          for (let i = 0; i < steps.length; i += 1) {
            if (st.aborted || ctx?.signal?.aborted) break;
            if (outcome) {
              notes.step = i + 1;
              const step = steps[i];
              if (!step?.selector) throw new Error('Missing guided selector');
              const target = pg.locator(step.selector);
              // A client-rendered page can create its first control seconds after load; later steps stay strict.
              await target.waitFor({state:'visible', timeout: i === 0 ? 10_000 : 3000});
              const info = await target.evaluate((el: {
                textContent:string; id:string; tagName:string; type:string; autocomplete:string; readOnly:boolean;
                form:null | {method:string; action:string; querySelector(selector:string):unknown};
                getAttribute(name:string):string|null;
              }, allowedOrigin: string) => {
                const textField = el.tagName === 'INPUT' && ['text','search'].includes(el.type) &&
                  (!el.autocomplete || el.autocomplete === 'off');
                return {
                  label: [el.textContent, el.id, el.getAttribute('aria-label'), el.getAttribute('title')].join(' '),
                  button: el.tagName === 'BUTTON' && !el.form,
                  field: textField && !el.form,
                  // Declared read-only search contract only: a text input in a same-origin GET form with no password or file input.
                  searchForm: textField && !!el.form && el.form.method === 'get' &&
                    new URL(el.form.action).origin === allowedOrigin &&
                    !el.form.querySelector('input[type=password],input[type=file]'),
                  writable: el.tagName === 'INPUT' && !el.readOnly,
                };
              }, origin);
              const control = info.field || (outcome.readOnlySearchForm === true && info.searchForm);
              if (isDestructive(info.label) || !(step.action === 'click' ? info.button || control : control && info.writable)) {
                throw new Error('Unsupported or unsafe guided control');
              }
              if (pair && i < pair.firstStep && step.action === 'input') {
                if (pair.epoch !== undefined) await pg.clock.setFixedTime(pair.epoch-1000*(pair.firstStep-i));
              }
              if (pair && i === pair.firstStep) {
                const setup = steps[i-1];
                if (setup?.action === 'input' && setup.selector === step.selector) {
                  const until = Date.now()+3000;
                  const ready = () => st.timeline.some(e=>e.stepIndex===i-1 && e.completed && e.status===200 &&
                    new URL(e.url).pathname===pair.path && new URL(e.url).searchParams.get(pair.parameter)===setup.value);
                  while (!ready() && !st.isAborted() && Date.now()<until) await sleepAbortable(50,st,ctx?.signal);
                  if (!ready()) throw new Error('Setup result not received');
                }
                await pg.waitForLoadState('networkidle',{timeout:3500});
                if (pair.epoch !== undefined) await pg.clock.setFixedTime(pair.epoch);
              }
              if (pair && i === steps.length - 1) {
                const until = Date.now()+3000;
                while (!st.isAborted() && Date.now()<until && !st.timeline.some(e=>
                    e.stepIndex===pair.firstStep && e.method==='GET' && new URL(e.url).pathname===pair.path &&
                    new URL(e.url).searchParams.get(pair.parameter)===pair.values[0])) {
                  await sleepAbortable(15,st,ctx?.signal);
                }
                const first = st.timeline.filter(e=>e.stepIndex===pair.firstStep && new URL(e.url).pathname===pair.path);
                if (first.length!==1 || first[0]?.completed) throw new Error('First query absent or already delivered');
                if (pair.epoch !== undefined) await pg.clock.setFixedTime(pair.epoch+1000);
              }
              if (!pair && i === steps.length - 1 && outcome.previousText) {
                const until = Date.now()+3500;
                while (!st.isAborted() && Date.now()<until && !await matchesOutcome(outcome.previousText)) {
                  await sleepAbortable(80,st,ctx?.signal);
                }
                const previous = st.timeline.filter(e=>e.method==='GET' && e.stepIndex===i-1 &&
                  new URL(e.url).pathname===outcome.path && e.completed && e.status===200);
                notes.previousObserved = previous.length===1 && await matchesOutcome(outcome.previousText);
                if (!notes.previousObserved) throw new Error('Previous result not observed');
              }
              if (i === steps.length - 1) {
                if (await pg.locator(outcome.selector).count() > 1) throw new Error('Ambiguous initial result');
                if (await matchesOutcome()) throw new Error('Outcome already present');
                notes.targetStart = st.counter;
              }
            }
            st.currentStep = i;
            lastStepStart = st.counter;
            await doStep(pg, steps[i] as JourneyStep, i, perturbation, notes, st, ctx?.signal);
          }
          if (st.aborted || ctx?.signal?.aborted) return;
          st.stepsDoneAt = st.now();
          st.lastArrivalAt = Math.max(st.lastArrivalAt, st.now());
          replayCompleted = true;

          switch (perturbation.kind) {
            case 'reorder': {
              const never = await pumpDone;
              if (never.length > 0) {
                missing = never.map((i) => `request#${i}`);
                applied = false;
                failureReason = `Requests never arrived to be reordered: ${missing.join(', ')}`;
              } else {
                applied = st.observedOrder.length === order.length;
                if (!applied) {
                  failureReason = `Observed delivery count (${st.observedOrder.length}) did not match requested order (${order.length})`;
                }
              }
              break;
            }
            case 'fail': {
              const end = Date.now() + stallMs;
              while (!st.failTargetDone && !st.isAborted() && Date.now() < end) {
                await sleepAbortable(20, st, ctx?.signal);
              }
              applied = st.failTargetApplied;
              if (applied && perturbation.mode === 'timeout') {
                await sleepAbortable(timeoutObserveMs, st, ctx?.signal);
              }
              if (!applied) {
                missing = [
                  perturbation.requestIdentityKey ?? `request#${perturbation.requestIndex}`,
                ];
                failureReason = st.failTargetSeen
                  ? `Fault delivery failed for target ${missing[0]}`
                  : `Target ${missing[0]} never occurred`;
              }
              break;
            }
            case 'duplicate':
              applied = notes.duplicateApplied === true && st.duplicateInteraction !== undefined;
              if (!applied) {
                failureReason = 'Duplicate was refused by the scope limiter or step was not a click';
              }
              break;
            case 'hang': {
              const end = Date.now() + stallMs;
              while (st.hangSeenAt === undefined && !st.isAborted() && Date.now() < end) {
                await sleepAbortable(20, st, ctx?.signal);
              }
              applied = st.hangSeenAt !== undefined;
              if (applied) {
                // The probe clicks away and back, so show the hung page as the user saw it.
                st.hungShot = await pg.screenshot({ path: screenshotPath, timeout: 3000 }).then(() => true, () => false);
                hangProbe = await probeHang(
                  pg,
                  st,
                  perturbation.probeTimeoutMs ?? 5000,
                  ctx?.signal,
                );
              } else {
                missing = [
                  perturbation.requestIdentityKey ?? `request#${perturbation.requestIndex}`,
                ];
                failureReason = `Target ${missing[0]} never occurred`;
              }
              break;
            }
            case 'navigate-away': {
              const end = Date.now() + stallMs;
              while (!st.navHeld && !st.isAborted() && Date.now() < end) {
                await sleepAbortable(20, st, ctx?.signal);
              }
              const heldNav = st.navHeld;
              if (heldNav) {
                await pg.goto(perturbation.navigateToUrl, { waitUntil: 'load', timeout: 10_000 });
                await sleepAbortable(perturbation.releaseAfterMs ?? 300, st, ctx?.signal);
                applied = await heldNav.respond();
                if (!applied) {
                  failureReason = 'Held navigate-away response failed to deliver';
                }
              } else {
                applied = false;
                missing = [
                  perturbation.requestIdentityKey ?? `request#${perturbation.requestIndex}`,
                ];
                failureReason = `Target ${missing[0]} never occurred`;
              }
              break;
            }
            case 'none':
              break;
          }
          await settle(st, 2000, ctx?.signal, steps.at(-1)?.action === 'input' ? { since: lastStepStart, withinMs: 900 } : undefined);
          if (outcome) {
            if (perturbation.kind === 'none') {
              // Retry the same strict visible, unique, exact-text contract. The
              // final observation below still decides the evidence after settling.
              const { expect } = await import('playwright/test');
              await expect.poll(async () => st.isAborted() || (await matchesOutcome() &&
                (!outcome.also || await matchesOutcome(outcome.also.text, outcome.also.selector))),
                { timeout: 2500, intervals: [100] }).toBe(true).catch(() => undefined);
            }
            if (pair) {
              await sleepAbortable(650,st,ctx?.signal);
              const input = pg.locator(steps.at(-1)?.selector ?? '');
              notes.latestInput = await input.inputValue({timeout:1000}) === pair.values[1];
              notes.previousVisible = await matchesOutcome(outcome.previousText);
            }
            if (outcome.visibleOnly) {
              await sleepAbortable(250,st,ctx?.signal);
              if (!steps.length && pg.url() !== journey.pageUrl) throw new Error('Page redirected');
            }
            notes.matchedText = await matchesOutcome();
            if (outcome.also) notes.matchedAdditional = await matchesOutcome(outcome.also.text, outcome.also.selector);
            notes.changed = steps.length > 0 && notes.matchedText === true;
            if (!notes.matchedText) notes.diagnostic = await pg.locator(outcome.selector).count() > 1
              ? 'ambiguous-result' : 'expected-visible-text-missing-or-different';
            else if (notes.matchedAdditional === false) notes.diagnostic = 'additional-text-missing-or-ambiguous';
          }
        };

        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<'timeout'>((r) => {
          timer = setTimeout(() => {
            r('timeout');
          }, Math.max(1000, budgetMs - 1500));
        });
        const cancelPromise = new Promise<'cancelled'>((r) => {
          if (ctx?.signal?.aborted) {
            r('cancelled');
            return;
          }
          ctx?.signal?.addEventListener(
            'abort',
            () => {
              r('cancelled');
            },
            { once: true },
          );
        });

        try {
          const outcome = await Promise.race([
            body().then(() => 'done' as const),
            timeout,
            cancelPromise,
          ]);
          if (outcome === 'timeout') {
            st.timedOut = true;
            st.aborted = true;
          } else if (outcome === 'cancelled') {
            st.cancelled = true;
            st.aborted = true;
          }
        } catch (err) {
          if (!st.cancelled) {
            status = 'replay-failed';
            failureReason = `Step ${options.guidedOutcome ? String(notes.step) : st.currentStep} failed: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`;
          }
        } finally {
          clearTimeout(timer);
        }

        if (!st.cancelled) {
          finalUrl = pg.url();
          if (!st.hungShot) await pg.screenshot({ path: screenshotPath, timeout: 3000 }).catch(() => undefined);
          const snap = (await pg.evaluate(SNAPSHOT_SCRIPT).catch(() => ({ text: '', html: '' }))) as {
            text: string;
            html: string;
          };
          visibleText = snap.text;
          domHtml = snap.html;
          if (options.accessibility && options.guidedOutcome && !allowMutations &&
              perturbation.kind === 'none' && notes.changed === true && !st.aborted &&
              !st.unauthorizedMutationBlocked && pg.url() === journey.pageUrl) {
            const { auditPage } = await import('./accessibility.js');
            Object.assign(options.accessibility, await auditPage(pg));
          }
          if (!st.appCrashed) {
            for (const path of apiProbes) {
              try {
                const probeUrl = new URL(path, origin).href;
                if (!isInScope(probeUrl, origin)) continue;
                const r = await context.request.get(probeUrl, {
                  timeout: 3000,
                  failOnStatusCode: false,
                  maxRedirects: 0,
                });
                if (r.status() >= 300 && r.status() < 400) continue;
                if (r.ok()) apiState[path] = await r.json().catch(() => r.text());
              } catch {
                // probe failed; leave it out
              }
            }
          }
        }
      }
    } catch (err) {
      status = 'infrastructure-crash';
      failureReason = err instanceof Error ? err.message.split('\n')[0] : String(err);
    } finally {
      ctx?.signal?.removeEventListener('abort', onAbort);
      st.aborted = true;

      // Explicitly abort any still-held routes before tearing down the context.
      for (const held of st.held.values()) {
        await held.route.abort('aborted').catch(() => undefined);
      }
      st.held.clear();
      for (const hung of st.hungRoutes) {
        await hung.abort('aborted').catch(() => undefined);
      }
      st.hungRoutes.length = 0;
      if (st.navHeld) {
        await st.navHeld.route.abort('aborted').catch(() => undefined);
        st.navHeld = undefined;
      }

      if (context) {
        if (tracing && options.trace) {
          try {
            const directory = resolve('.outoforder','traces');
            await mkdir(directory,{recursive:true,mode:0o700});
            await context.tracing.stop({path:resolve(directory,basename(options.outDir)+'.zip')});
            options.trace.saved = true;
          } catch {
            // Diagnostic failures must not decide a comparison or prevent cleanup.
          }
        }
        if (typeof context.unrouteAll === 'function') {
          await context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
        }
        try {
          await context.close();
          cleanupAcknowledged = true;
        } catch {
          cleanupAcknowledged = false;
        }
      } else {
        cleanupAcknowledged = true;
      }
    }

    if (st.cancelled) status = 'cancelled';
    else if (st.timedOut && status === 'ok') status = 'timeout';
    else if (st.appCrashed && status === 'ok') status = 'application-crash';
    else if (st.unauthorizedMutationBlocked && status === 'ok') {
      status = 'replay-failed';
      applied = false;
      failureReason = 'Unauthorized mutating request was blocked in read-only mode';
    }

    const endMs = st.now();
    for (const ev of st.timeline) {
      if (!ev.completed) ev.deliveredAt = Math.max(ev.sentAt, endMs);
    }

    const execution: ExecutionMetadata = {
      status,
      replayCompleted,
      perturbationApplied: applied,
      timedOut: st.timedOut,
      cancelled: st.cancelled,
      underlyingCancelled: (st.cancelled || st.timedOut) && cleanupAcknowledged,
      cleanupAcknowledged,
      isolationStatus,
      resetVerified,
      diagnostics: { ...notes, runIndex: runCounter },
    };
    if (st.duplicateInteraction) {
      execution.duplicateInteraction = st.duplicateInteraction;
    }
    if (perturbation.kind === 'reorder') {
      execution.requestedOrder = perturbation.deliveryOrder;
      execution.observedOrder = st.observedOrder;
    }
    if (st.unmatchedRequests.length > 0) {
      execution.unmatchedRequests = st.unmatchedRequests;
    }
    if (missing.length > 0) execution.missingRequests = missing;
    if (failureReason) execution.failureReason = failureReason;

    const result: RunResult = {
      journeyId: journey.id,
      perturbation,
      finalUrl,
      visibleText,
      domHtml,
      apiState,
      consoleErrors: st.consoleErrors,
      browserErrors: st.browserErrors,
      requestTimeline: st.timeline,
      screenshotPath: relativeShotPath,
      durationMs: endMs,
      execution,
    };
    if (hangProbe) result.hangProbe = hangProbe;
    if (st.appCrashed) result.crashed = true;
    return result;
  };

  // Simple semaphore so at most `concurrency` runs touch the backend at once.
  let active = 0;
  const waiting: Array<() => void> = [];
  const acquire = async (): Promise<void> => {
    if (active < concurrency) {
      active += 1;
      return;
    }
    await new Promise<void>((r) => waiting.push(r));
  };
  const release = (): void => {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  };

  return async (journey, perturbation, ctx) => {
    await acquire();
    try {
      let result = await runOnce(journey, perturbation, ctx);
      for (let attempt = 0; attempt < crashRetries; attempt += 1) {
        const crashed = result.execution?.status === 'infrastructure-crash';
        if (!crashed || ctx?.signal?.aborted || !options.browser.isConnected()) break;
        result = await runOnce(journey, perturbation, ctx);
        result.execution = {
          ...(result.execution as ExecutionMetadata),
          diagnostics: {
            ...result.execution?.diagnostics,
            retriedAfterInfrastructureCrash: attempt + 1,
          },
        };
      }
      return result;
    } finally {
      release();
    }
  };
}
