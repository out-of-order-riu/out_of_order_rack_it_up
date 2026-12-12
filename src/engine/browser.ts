import { chromium, type Browser, type BrowserContext } from 'playwright';

export interface LaunchOptions {
  headed?: boolean;
}

export const VIEWPORT = { width: 1280, height: 800 } as const;

export async function launch(options: LaunchOptions = {}): Promise<Browser> {
  return chromium.launch({ headless: !options.headed });
}

/**
 * One fresh context per run so cookies, storage and cache never leak between runs.
 * Fixed viewport and reduced motion keep screenshots and DOM stable.
 */
export async function newContext(browser: Browser, storageState?: string): Promise<BrowserContext> {
  return browser.newContext({
    viewport: VIEWPORT,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    // Logged-in scans: cookies/localStorage from a Playwright storageState file. Each run still gets a fresh context.
    ...(storageState !== undefined ? { storageState } : {}),
  });
}

export async function close(browser: Browser): Promise<void> {
  await Promise.allSettled(browser.contexts().map((c) => c.close()));
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      browser.close(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 4000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Installs an init-script WebSocket guard on a BrowserContext that blocks cross-origin
 * WebSocket connections (and all WebSockets in read-only mode) before they open, without
 * incurring Playwright's routeWebSocket browser-shutdown hang on Windows/Chromium.
 */
export async function installWebSocketGuard(
  context: BrowserContext,
  verifiedOrigin: string,
  allowMutations: boolean,
): Promise<void> {
  const target = new URL(verifiedOrigin);
  const expectedWsProtocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
  const expectedHost = target.host;
  const script = `(() => {
    const proto = ${JSON.stringify(expectedWsProtocol)};
    const host = ${JSON.stringify(expectedHost)};
    const mutations = ${JSON.stringify(allowMutations)};
    const NativeWS = globalThis.WebSocket;
    if (!NativeWS) return;
    function GuardedWebSocket(url, protocols) {
      let allowed = false;
      if (mutations) {
        try {
          const parsed = new URL(String(url), globalThis.location.href);
          allowed = parsed.protocol === proto && parsed.host === host;
        } catch {
          allowed = false;
        }
      }
      if (!allowed) {
        throw new DOMException('WebSocket blocked by OutOfOrder safety policy', 'SecurityError');
      }
      return protocols !== undefined ? new NativeWS(url, protocols) : new NativeWS(url);
    }
    GuardedWebSocket.prototype = NativeWS.prototype;
    Object.defineProperty(globalThis, 'WebSocket', {
      value: GuardedWebSocket,
      configurable: false,
      writable: false,
    });
  })();`;
  await context.addInitScript({ content: script });
}
