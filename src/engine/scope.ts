import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export type VerifyMethod = 'localhost' | 'well-known' | 'meta-tag';

export interface VerifyResult {
  allowed: boolean;
  method?: VerifyMethod;
  reason: string;
  origin?: string;
}

export type FetchText = (url: string) => Promise<{ ok: boolean; text: string }>;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const WELL_KNOWN_PATH = '/.well-known/outoforder.txt';
// Text heuristic only; the read-only method guard remains the real protection.
const DESTRUCTIVE = /log\s?out|sign\s?out|delete|remove\s+(?:account|all|everything)|unsubscribe|deactivate|close\s+(?:my\s+)?account|cancel\s+(?:my\s+)?(?:subscription|account|membership|order)|terminate|erase|wipe|purge|destroy|clear\s+all|reset\s+(?:account|data|everything)/i;

export const TOKEN_DIR = '.outoforder';
export const TOKEN_FILE = 'token';

const defaultFetch: FetchText = async (url) => {
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  return { ok: res.ok, text: res.ok ? await res.text() : '' };
};

export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname.toLowerCase());
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when the HTML has <meta name="outoforder-verify" content="TOKEN"> (attribute order free). */
export function hasVerifyMeta(html: string, token: string): boolean {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  const t = escapeRegExp(token);
  return tags.some(
    (tag) =>
      /\bname\s*=\s*["']outoforder-verify["']/i.test(tag) &&
      new RegExp(`(?<![\\w-])content\\s*=\\s*["']${t}["']`, 'i').test(tag),
  );
}

/**
 * Decide whether the scanner may run against `url`. Nothing is launched before this passes.
 * Local hosts are always allowed; anything else needs the project token served by the target.
 */
export async function verifyTarget(
  url: string,
  token: string | undefined,
  fetchText: FetchText = defaultFetch,
): Promise<VerifyResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { allowed: false, reason: `"${url}" is not a valid URL.` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reason: `Unsupported protocol ${parsed.protocol}` };
  }
  const origin = parsed.origin;

  if (isLocalHost(parsed.hostname)) {
    return { allowed: true, method: 'localhost', reason: 'Local development host', origin };
  }
  if (!token) {
    return {
      allowed: false,
      reason: `${origin} is not a local host and no scan token exists. Run "outoforder init", then publish the token on the target.`,
    };
  }

  try {
    const wk = await fetchText(origin + WELL_KNOWN_PATH);
    if (wk.ok && wk.text.includes(token)) {
      return { allowed: true, method: 'well-known', reason: `Token found at ${WELL_KNOWN_PATH}`, origin };
    }
  } catch {
    // fall through to the meta tag check
  }
  try {
    const page = await fetchText(parsed.href);
    if (page.ok && hasVerifyMeta(page.text, token)) {
      return { allowed: true, method: 'meta-tag', reason: 'outoforder-verify meta tag matches', origin };
    }
  } catch {
    // fall through to refusal
  }
  return {
    allowed: false,
    reason: `Refusing to scan ${origin}: ownership not verified. Serve the token at ${WELL_KNOWN_PATH} or add <meta name="outoforder-verify" content="TOKEN">.`,
  };
}

/** HTTP methods considered read-only by default (note: applications may still have side effects on GET). */
export const READ_ONLY_HTTP_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isReadOnlyMethod(method: string): boolean {
  return READ_ONLY_HTTP_METHODS.has(method.toUpperCase());
}

/** Same-origin check for HTTP/HTTPS URLs. */
export function isInScope(requestUrl: string, verifiedOrigin: string): boolean {
  try {
    const req = new URL(requestUrl);
    if (req.protocol !== 'http:' && req.protocol !== 'https:') return false;
    return req.origin === new URL(verifiedOrigin).origin;
  } catch {
    return false;
  }
}

/** Same-origin check for WebSocket URLs (ws:/wss:) mapped onto http:/https:. */
export function isWebSocketInScope(wsUrl: string, verifiedOrigin: string): boolean {
  try {
    const parsed = new URL(wsUrl);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return false;
    const mappedProtocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    const target = new URL(verifiedOrigin);
    return mappedProtocol === target.protocol && parsed.host === target.host;
  } catch {
    return false;
  }
}

export function isDestructive(elementText: string): boolean {
  return DESTRUCTIVE.test(elementText);
}

export interface LimiterOptions {
  maxExtraPerSecond?: number;
  maxDuplicatesPerAction?: number;
  now?: () => number;
}

export interface Limiter {
  /** Call before any scanner-added request (duplicate replay, fault on a mutation). */
  tryExtraRequest(): boolean;
  /** Call before duplicating an action; at most maxDuplicatesPerAction per action id. */
  tryDuplicate(actionId: string): boolean;
  readonly limits: { maxExtraPerSecond: number; maxDuplicatesPerAction: number };
}

export function createLimiter(options: LimiterOptions = {}): Limiter {
  const maxExtraPerSecond = options.maxExtraPerSecond ?? 5;
  const maxDuplicatesPerAction = options.maxDuplicatesPerAction ?? 1;
  const now = options.now ?? Date.now;
  let stamps: number[] = [];
  const dupes = new Map<string, number>();

  return {
    limits: { maxExtraPerSecond, maxDuplicatesPerAction },
    tryExtraRequest() {
      const t = now();
      stamps = stamps.filter((s) => t - s < 1000);
      if (stamps.length >= maxExtraPerSecond) return false;
      stamps.push(t);
      return true;
    },
    tryDuplicate(actionId) {
      const used = dupes.get(actionId) ?? 0;
      if (used >= maxDuplicatesPerAction) return false;
      dupes.set(actionId, used + 1);
      return true;
    },
  };
}

export interface AuditInfo {
  target: string;
  origin: string;
  method: VerifyMethod;
  reason: string;
  verifiedAt: string;
  limits: { maxExtraPerSecond: number; maxDuplicatesPerAction: number; allowDestructive: boolean };
}

export async function writeAuditLog(path: string, info: AuditInfo): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(info, null, 2) + '\n', 'utf8');
}

/** Creates .outoforder/token if missing and returns the token. */
export async function initToken(baseDir: string = process.cwd()): Promise<{ token: string; path: string; created: boolean }> {
  const path = resolve(baseDir, TOKEN_DIR, TOKEN_FILE);
  const existing = await loadToken(baseDir);
  if (existing) return { token: existing, path, created: false };
  const token = randomBytes(16).toString('hex');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, token + '\n', 'utf8');
  return { token, path, created: true };
}

export async function loadToken(baseDir: string = process.cwd()): Promise<string | undefined> {
  try {
    const raw = await readFile(resolve(baseDir, TOKEN_DIR, TOKEN_FILE), 'utf8');
    return raw.trim() || undefined;
  } catch {
    return undefined;
  }
}
