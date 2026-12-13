import { createHash } from 'node:crypto';
import type { RequestEvent, RequestIdentity } from '../contracts.js';

export const SENSITIVE_KEY_PATTERN =
  /(pass(word|phrase)?|secret|token|auth(orization)?|api[-_]?key|cookie|session|jwt|bearer|credit[-_]?card|card[-_]?num|cvv|cvc|ssn|pin|sig(nature)?)/i;

const SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /\bBasic\s+[A-Za-z0-9+/]+=*/gi,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/g,
  /\bsk_(live|test)_[A-Za-z0-9]{8,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];

const VALID_HEX_FINGERPRINT_PATTERN = /^[0-9a-f]{16,64}$/i;

function redactInlineSecrets(input: string): string {
  let out = input;
  for (const pat of SENSITIVE_VALUE_PATTERNS) {
    out = out.replace(pat, '<REDACTED>');
  }
  return out;
}

function redactMalformedUrl(rawUrl: string): string {
  // Strip fragment and userinfo (scheme://user:pass@host -> scheme://<REDACTED>@host)
  const noFragment = rawUrl.split('#')[0] ?? rawUrl;
  const noUserinfo = noFragment.replace(
    /^([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/i,
    '$1<REDACTED>@',
  );
  const qIdx = noUserinfo.indexOf('?');
  if (qIdx < 0) {
    return redactInlineSecrets(noUserinfo);
  }
  const base = noUserinfo.slice(0, qIdx);
  const queryStr = noUserinfo.slice(qIdx + 1);
  const redactedPairs = queryStr
    .split('&')
    .filter((pair) => pair.length > 0)
    .map((pair) => {
      const eqIdx = pair.indexOf('=');
      if (eqIdx < 0) {
        return SENSITIVE_KEY_PATTERN.test(pair) ? `${pair}=<REDACTED>` : pair;
      }
      const k = pair.slice(0, eqIdx);
      const v = pair.slice(eqIdx + 1);
      return SENSITIVE_KEY_PATTERN.test(k)
        ? `${k}=<REDACTED>`
        : `${k}=${redactInlineSecrets(v)}`;
    })
    .sort();
  return `${redactInlineSecrets(base)}?${redactedPairs.join('&')}`;
}

// Machine-generated values (random seed, epoch cache-buster, UUID) differ on every replay and
// must not make an otherwise identical request look new. Typed or fixed values never match.
// shortcut: shape-based, so a UUID-valued id collapses across items; upgrade to cross-replay diffing.
const VOLATILE_VALUE = /^(0?\.\d{6,}(?:-\d+)?|\d{10}|\d{13}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Redacts sensitive query parameter values and userinfo, and normalizes query ordering.
 *
 * - Absolute URLs preserve their sanitized origin (`protocol + host + port`, without userinfo)
 *   so requests to different hosts/ports NEVER collapse into identical request identities.
 * - Relative URLs keep canonical relative path + sorted redacted query.
 * - Malformed URLs still undergo userinfo and sensitive query redaction.
 */
export function normalizeRequestUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const hasExplicitScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);

  try {
    const parsed = hasExplicitScheme
      ? new URL(trimmed)
      : new URL(trimmed, 'http://relative.invalid');

    const params = Array.from(parsed.searchParams.entries())
      .map(([k, v]): [string, string] => [
        k,
        SENSITIVE_KEY_PATTERN.test(k) ? '<REDACTED>' : VOLATILE_VALUE.test(v) ? '<volatile>' : redactInlineSecrets(v),
      ])
      .sort(([aKey, aVal], [bKey, bVal]) => {
        const keyCmp = aKey.localeCompare(bKey);
        return keyCmp !== 0 ? keyCmp : aVal.localeCompare(bVal);
      });

    const query = params
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    const pathAndQuery = `${parsed.pathname}${query.length > 0 ? `?${query}` : ''}`;

    if (hasExplicitScheme) {
      // `parsed.origin` automatically excludes username/password userinfo.
      const origin = parsed.origin === 'null' ? `${parsed.protocol}//${parsed.host}` : parsed.origin;
      return `${origin.toLowerCase()}${pathAndQuery}`;
    }
    return pathAndQuery;
  } catch {
    return redactMalformedUrl(trimmed);
  }
}

function redactValue(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'string') {
    return redactInlineSecrets(value);
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '<CYCLE>';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '<REDACTED>' : redactValue(v, seen);
  }
  return out;
}

function redactFormEncodedBody(raw: string): string | null {
  if (!raw.includes('=')) {
    return null;
  }
  const parts = raw.split('&');
  if (!parts.every((p) => p.includes('='))) {
    return null;
  }
  const params = new URLSearchParams(raw);
  const entries = Array.from(params.entries())
    .map(([k, v]): [string, string] => [
      k,
      SENSITIVE_KEY_PATTERN.test(k) ? '<REDACTED>' : redactInlineSecrets(v),
    ])
    .sort(([aKey, aVal], [bKey, bVal]) => {
      const keyCmp = aKey.localeCompare(bKey);
      return keyCmp !== 0 ? keyCmp : aVal.localeCompare(bVal);
    });
  return entries.map(([k, v]) => `${k}=${v}`).join('&');
}

/** Validates a caller-supplied precomputed hex body fingerprint (16–64 hex chars). */
export function isValidBodyFingerprint(fp: string | undefined): fp is string {
  return typeof fp === 'string' && VALID_HEX_FINGERPRINT_PATTERN.test(fp.trim());
}

/**
 * Computes a credential-safe SHA-256 fingerprint (16 hex chars) for a request body.
 * Redacts sensitive JSON keys, form-urlencoded keys, and inline tokens prior to hashing.
 * Never returns or embeds raw sensitive fields.
 */
export function fingerprintRequestBody(
  body: string | Record<string, unknown> | undefined,
): string | undefined {
  if (body === undefined) {
    return undefined;
  }
  let canonical: string;
  if (typeof body === 'string') {
    try {
      const parsed = JSON.parse(body) as unknown;
      canonical = JSON.stringify(redactValue(parsed));
    } catch {
      const formRedacted = redactFormEncodedBody(body);
      canonical = formRedacted ?? redactInlineSecrets(body);
    }
  } else {
    canonical = JSON.stringify(redactValue(body));
  }
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/**
 * Assigns deterministic composite RequestIdentity objects to every RequestEvent
 * in a timeline, tracking occurrence ordinals for repeated identical endpoints.
 */
export function assignRequestIdentities(
  events: readonly RequestEvent[],
): RequestIdentity[] {
  const occurrenceCounts = new Map<string, number>();
  const identities: RequestIdentity[] = [];

  for (const ev of events) {
    const method = ev.method.toUpperCase();
    const normalizedUrl = normalizeRequestUrl(ev.url);
    const bodyFingerprint = isValidBodyFingerprint(ev.requestBodyFingerprint)
      ? ev.requestBodyFingerprint.trim().toLowerCase()
      : fingerprintRequestBody(ev.requestBody);

    const baseSig = [
      method,
      normalizedUrl,
      bodyFingerprint ? `body:${bodyFingerprint}` : '',
      ev.stepIndex !== undefined ? `step:${ev.stepIndex}` : '',
      ev.initiator ? `init:${redactInlineSecrets(ev.initiator)}` : '',
    ]
      .filter((part) => part.length > 0)
      .join('|');

    const occurrence = occurrenceCounts.get(baseSig) ?? 0;
    occurrenceCounts.set(baseSig, occurrence + 1);

    const identity: RequestIdentity = {
      key: `${baseSig}#${occurrence}`,
      method,
      normalizedUrl,
      occurrence,
    };
    if (bodyFingerprint !== undefined) {
      identity.bodyFingerprint = bodyFingerprint;
    }
    if (ev.stepIndex !== undefined) {
      identity.stepIndex = ev.stepIndex;
    }
    if (ev.initiator !== undefined) {
      identity.initiator = redactInlineSecrets(ev.initiator);
    }
    identities.push(identity);
  }

  return identities;
}

export interface RequestMatchingReport {
  matched: boolean;
  ambiguous: boolean;
  missingFromPerturbed: string[];
  unexpectedInPerturbed: string[];
  ambiguousKeys: string[];
  baselineIdentities: RequestIdentity[];
  perturbedIdentities: RequestIdentity[];
}

/**
 * Compares baseline and perturbed request timelines using composite identities.
 * Detects missing requests, unexpected requests, and ambiguous repeated-endpoint matching.
 */
export function matchRequestTimelines(
  baselineEvents: readonly RequestEvent[],
  perturbedEvents: readonly RequestEvent[],
  allowExtraDuplicates = false,
): RequestMatchingReport {
  const baselineIdentities = assignRequestIdentities(baselineEvents);
  const perturbedIdentities = assignRequestIdentities(perturbedEvents);

  const baseKeys = new Set(baselineIdentities.map((id) => id.key));
  const pertKeys = new Set(perturbedIdentities.map((id) => id.key));

  const missingFromPerturbed: string[] = [];
  for (const key of baseKeys) {
    if (!pertKeys.has(key)) {
      missingFromPerturbed.push(key);
    }
  }

  const unexpectedInPerturbed: string[] = [];
  for (const key of pertKeys) {
    if (!baseKeys.has(key)) {
      unexpectedInPerturbed.push(key);
    }
  }

  // Detect ambiguity: repeated identical (method + normalizedUrl) requests lacking
  // distinguishing stepIndex/bodyFingerprint/initiator where counts diverge OR where
  // multiple undifferentiated identical requests are targeted for reordering.
  const baseCountsByEndpoint = new Map<string, number>();
  const undifferentiatedBase = new Set<string>();
  for (const id of baselineIdentities) {
    const ep = `${id.method} ${id.normalizedUrl}`;
    baseCountsByEndpoint.set(ep, (baseCountsByEndpoint.get(ep) ?? 0) + 1);
    if (
      id.stepIndex === undefined &&
      id.bodyFingerprint === undefined &&
      id.initiator === undefined
    ) {
      undifferentiatedBase.add(ep);
    }
  }

  const pertCountsByEndpoint = new Map<string, number>();
  for (const id of perturbedIdentities) {
    const ep = `${id.method} ${id.normalizedUrl}`;
    pertCountsByEndpoint.set(ep, (pertCountsByEndpoint.get(ep) ?? 0) + 1);
  }

  const ambiguousKeys: string[] = [];
  for (const [ep, baseCount] of baseCountsByEndpoint.entries()) {
    const pertCount = pertCountsByEndpoint.get(ep) ?? 0;
    if (undifferentiatedBase.has(ep) && baseCount > 1 && !allowExtraDuplicates) {
      ambiguousKeys.push(`${ep} (undifferentiated repeated requests: baseline=${baseCount}, perturbed=${pertCount})`);
    }
  }

  const hasUnexpected = !allowExtraDuplicates && unexpectedInPerturbed.length > 0;
  const matched =
    missingFromPerturbed.length === 0 && !hasUnexpected && ambiguousKeys.length === 0;

  return {
    matched,
    ambiguous: ambiguousKeys.length > 0,
    missingFromPerturbed,
    unexpectedInPerturbed,
    ambiguousKeys,
    baselineIdentities,
    perturbedIdentities,
  };
}

/**
 * Compatibility adapter mapping a numeric request index (Member 1's legacy interface)
 * to its composite RequestIdentity key.
 */
export function resolveIdentityByIndex(
  events: readonly RequestEvent[],
  requestIndex: number,
): RequestIdentity | undefined {
  const identities = assignRequestIdentities(events);
  const pos = events.findIndex((ev) => ev.index === requestIndex);
  return pos >= 0 ? identities[pos] : undefined;
}
