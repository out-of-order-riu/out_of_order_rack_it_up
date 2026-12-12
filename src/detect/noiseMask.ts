import { load } from 'cheerio';
import type { RunResult } from '../contracts.js';

export interface RegexReplacement {
  name: string;
  pattern: RegExp;
  replacement: string;
}

export interface NoiseMaskConfig {
  /** Additional JSON paths or DOM locators that must NEVER be masked. */
  protectedPaths?: string[];
  /** Explicit JSON paths or DOM locators allowed to be masked even with 1 baseline. */
  explicitVolatilePaths?: string[];
}

export interface NoiseMask {
  /** Resilient DOM text paths whose content varied across baseline runs. */
  volatileDomTextPaths: ReadonlySet<string>;
  /** Resilient DOM attribute paths (`<locator>@<attrName>`) whose values varied across baselines. */
  volatileDomAttrs: ReadonlySet<string>;
  /** Element-scoped volatile CSS class tokens (`locator -> Set<className>`). */
  volatileClassesByElement: ReadonlyMap<string, ReadonlySet<string>>;
  /** Dotted/indexed JSON paths in apiState that varied across baseline runs. */
  volatileJsonPaths: ReadonlySet<string>;
  /** Context-scoped regexes derived ONLY from baseline-volatile text segments (never global). */
  volatileTextPatterns: readonly RegExp[];
  /** Normalized console errors already observed in clean baseline runs. */
  baselineConsoleErrors: ReadonlySet<string>;
  /**
   * Correctness-relevant semantic fields (entity IDs, dates, prices, quantities, selections)
   * that were observed to be unstable across baselines. These are NOT masked; instead they
   * signal baseline uncertainty (INCONCLUSIVE).
   */
  unstableProtectedFields: readonly string[];
  /** Protected semantic field names/paths enforced by this mask. */
  protectedPaths: ReadonlySet<string>;
}

/**
 * Pattern fragments used ONLY to generalize text segments that were ALREADY proven
 * volatile across multiple baseline runs (never applied globally to stable fields).
 */
const VOLATILE_SUBSTRING_RULES: readonly RegexReplacement[] = [
  {
    name: 'iso-date',
    pattern: /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?/g,
    replacement: '<ISO_DATE>',
  },
  {
    name: 'uuid',
    pattern: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
    replacement: '<UUID>',
  },
  {
    name: 'clock-time',
    pattern: /\d{1,2}:\d{2}(?::\d{2})?(?:\s?[APap][Mm])?/g,
    replacement: '<TIME>',
  },
  {
    name: 'epoch-ms',
    pattern: /\b1[6-9]\d{11}\b/g,
    replacement: '<EPOCH_MS>',
  },
  {
    name: 'relative-time',
    pattern: /\d+\s*(?:ms|s|sec|secs|second|seconds|min|mins|minute|minutes)\s*ago/gi,
    replacement: '<REL_TIME>',
  },
];

const DEFAULT_PROTECTED_FIELD_PATTERN =
  /(^|[.#@[\]_-\s])(customer[-_]?id|user[-_]?id|order[-_]?id|account[-_]?id|entity[-_]?id|product[-_]?id|item[-_]?id|appointment[-_]?date|selected[-_]?date|booking[-_]?date|scheduled[-_]?at|due[-_]?date|delivery[-_]?date|price|amount|total|subtotal|cost|quantity|qty|order[-_]?count|selected|selection|query|search[-_]?query)($|[.#@[\]_-\s])/i;

interface DomElementLike {
  type: string;
  tagName: string;
  attribs: Record<string, string>;
  children: DomNodeLike[];
}

interface DomTextLike {
  type: string;
  data: string;
}

type DomNodeLike = DomElementLike | DomTextLike | { type: string };

interface DomSnapshot {
  textByPath: Map<string, string>;
  attrsByPath: Map<string, string>;
  classesByPath: Map<string, Set<string>>;
}

function isElementNode(node: DomNodeLike): node is DomElementLike {
  const kind = node.type;
  return kind === 'tag' || kind === 'script' || kind === 'style';
}

function isTextNode(node: DomNodeLike): node is DomTextLike {
  return node.type === 'text' && 'data' in node;
}

function normalizeWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

/**
 * Applies timestamp/UUID normalization ONLY to a string already known to be from
 * a volatile location or console log (never called blindly on stable semantic content).
 */
export function normalizeVolatileString(input: string): string {
  let out = input;
  for (const rule of VOLATILE_SUBSTRING_RULES) {
    out = out.replace(rule.pattern, rule.replacement);
  }
  return normalizeWhitespace(out);
}

function isProtectedPath(path: string, extraProtected: ReadonlySet<string>): boolean {
  if (extraProtected.has(path)) {
    return true;
  }
  return DEFAULT_PROTECTED_FIELD_PATTERN.test(path);
}

/**
 * Computes a resilient locator for a DOM element, preferring stable semantic anchors
 * (`#id`, `[data-testid]`, `[data-test]`, `[name]`) over positional sibling indices so
 * structural DOM insertions elsewhere do not shift masks onto unrelated elements.
 */
function elementLocator(
  el: DomElementLike,
  parentPath: string,
  siblingTagIdx: number,
): string {
  const tag = el.tagName.toLowerCase();
  const id = el.attribs['id']?.trim();
  if (id && !/[0-9a-f]{8}-[0-9a-f]{4}/i.test(id)) {
    return `${tag}#${id}`;
  }
  const testId = el.attribs['data-testid']?.trim() ?? el.attribs['data-test']?.trim();
  if (testId) {
    return `${tag}[data-testid="${testId}"]`;
  }
  const name = el.attribs['name']?.trim();
  if (name) {
    return `${tag}[name="${name}"]`;
  }
  return parentPath.length > 0 ? `${parentPath}>${tag}[${siblingTagIdx}]` : `${tag}[${siblingTagIdx}]`;
}

function walkDom(node: DomNodeLike, path: string, snapshot: DomSnapshot): void {
  if (!isElementNode(node)) {
    return;
  }

  for (const [attrName, attrVal] of Object.entries(node.attribs)) {
    if (attrName === 'class') {
      const tokens = attrVal
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      snapshot.classesByPath.set(path, new Set(tokens));
    } else {
      snapshot.attrsByPath.set(`${path}@${attrName}`, normalizeWhitespace(attrVal));
    }
  }

  const childTagCounts = new Map<string, number>();
  let textIdx = 0;

  for (const child of node.children) {
    if (isTextNode(child)) {
      const normalized = normalizeWhitespace(child.data);
      if (normalized.length > 0) {
        snapshot.textByPath.set(`${path}#text[${textIdx}]`, normalized);
        textIdx += 1;
      }
    } else if (isElementNode(child)) {
      const tag = child.tagName.toLowerCase();
      const idx = childTagCounts.get(tag) ?? 0;
      childTagCounts.set(tag, idx + 1);
      const childPath = elementLocator(child, path, idx);
      walkDom(child, childPath, snapshot);
    }
  }
}

function extractDomSnapshot(html: string): DomSnapshot {
  const snapshot: DomSnapshot = {
    textByPath: new Map<string, string>(),
    attrsByPath: new Map<string, string>(),
    classesByPath: new Map<string, Set<string>>(),
  };
  const $ = load(html);
  const rootChildren = $.root().children().toArray() as unknown as DomNodeLike[];
  const rootCounts = new Map<string, number>();
  for (const child of rootChildren) {
    if (isElementNode(child)) {
      const tag = child.tagName.toLowerCase();
      const idx = rootCounts.get(tag) ?? 0;
      rootCounts.set(tag, idx + 1);
      const childPath = elementLocator(child, '', idx);
      walkDom(child, childPath, snapshot);
    }
  }
  return snapshot;
}

function collectJsonLeaves(
  value: unknown,
  path: string,
  out: Map<string, string>,
): void {
  if (value === null || value === undefined || typeof value !== 'object') {
    const serialized =
      typeof value === 'string' ? normalizeWhitespace(value) : JSON.stringify(value);
    out.set(path, serialized);
    return;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      collectJsonLeaves(value[i], `${path}[${i}]`, out);
    }
    return;
  }

  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  for (const [key, childVal] of entries) {
    const nextPath = path.length > 0 ? `${path}.${key}` : key;
    collectJsonLeaves(childVal, nextPath, out);
  }
}

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds a context-scoped regex from a set of baseline-varying text samples at the same
 * DOM text location. Only matches text with the same surrounding template, replacing ONLY
 * the varying dynamic token(s) (timestamps, UUIDs, numbers, etc.) — never matching
 * unrelated parts of visibleText.
 */
function buildAnchoredVolatilePattern(samples: readonly string[]): RegExp | null {
  if (samples.length < 2) {
    return null;
  }

  // Try normalizing known volatile tokens first; if all samples collapse to the same template,
  // build an exact anchored regex for that template!
  const normalizedSamples = samples.map((s) => normalizeVolatileString(s));
  const firstTemplate = normalizedSamples[0];
  if (
    firstTemplate &&
    firstTemplate.length > 0 &&
    normalizedSamples.every((t) => t === firstTemplate)
  ) {
    const regexSource = escapeRegexLiteral(firstTemplate)
      .replace(
        /<ISO_DATE>/g,
        '\\d{4}-\\d{2}-\\d{2}(?:[T ]\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})?)?',
      )
      .replace(/<UUID>/g, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
      .replace(/<TIME>/g, '\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s?[APap][Mm])?')
      .replace(/<EPOCH_MS>/g, '\\b1[6-9]\\d{11}\\b')
      .replace(
        /<REL_TIME>/g,
        '\\d+\\s*(?:ms|s|sec|secs|second|seconds|min|mins|minute|minutes)\\s*ago',
      );
    return new RegExp(regexSource, 'gi');
  }

  // Fallback: find longest common prefix and suffix across samples (e.g., "tick-1" vs "tick-2")
  const s0 = samples[0] ?? '';
  let prefixLen = s0.length;
  for (const s of samples.slice(1)) {
    let i = 0;
    while (i < prefixLen && i < s.length && s0[i] === s[i]) {
      i += 1;
    }
    prefixLen = i;
  }

  let suffixLen = s0.length - prefixLen;
  for (const s of samples.slice(1)) {
    let i = 0;
    while (
      i < suffixLen &&
      i < s.length - prefixLen &&
      s0[s0.length - 1 - i] === s[s.length - 1 - i]
    ) {
      i += 1;
    }
    suffixLen = i;
  }

  const prefix = s0.slice(0, prefixLen);
  const suffix = suffixLen > 0 ? s0.slice(s0.length - suffixLen) : '';
  if (prefix.trim().length >= 2 || suffix.trim().length >= 2) {
    return new RegExp(
      `${escapeRegexLiteral(prefix)}\\S+${escapeRegexLiteral(suffix)}`,
      'g',
    );
  }

  return null;
}

/**
 * Builds a context-sensitive NoiseMask strictly from baseline evidence (and optional explicit config).
 *
 * Guarantees:
 * - Never masks stable semantic fields merely because they resemble UUIDs, dates, or times.
 * - Protects semantic fields (entity IDs, appointment dates, prices, quantities, selections).
 * - Reports unstable protected baseline fields in `unstableProtectedFields` instead of masking them.
 * - Scopes volatile CSS classes to the specific element locator where volatility occurred.
 */
export function buildNoiseMask(
  baselines: readonly RunResult[],
  config: NoiseMaskConfig = {},
): NoiseMask {
  const volatileDomTextPaths = new Set<string>();
  const volatileDomAttrs = new Set<string>();
  const volatileClassesByElement = new Map<string, Set<string>>();
  const volatileJsonPaths = new Set<string>();
  const volatileTextPatterns: RegExp[] = [];
  const baselineConsoleErrors = new Set<string>();
  const unstableProtectedFields = new Set<string>();
  const protectedPaths = new Set<string>(config.protectedPaths ?? []);

  for (const explicit of config.explicitVolatilePaths ?? []) {
    if (explicit.includes('@')) {
      volatileDomAttrs.add(explicit);
    } else if (explicit.includes('#text[')) {
      volatileDomTextPaths.add(explicit);
    } else {
      volatileJsonPaths.add(explicit);
    }
  }

  for (const run of baselines) {
    for (const err of run.consoleErrors) {
      baselineConsoleErrors.add(normalizeVolatileString(err));
    }
  }

  if (baselines.length >= 2) {
    // 1. DOM volatility across baselines (using resilient element locators)
    const snapshots = baselines.map((b) => extractDomSnapshot(b.domHtml));
    const allTextPaths = new Set<string>();
    const allAttrPaths = new Set<string>();
    const allClassPaths = new Set<string>();

    for (const snap of snapshots) {
      for (const k of snap.textByPath.keys()) allTextPaths.add(k);
      for (const k of snap.attrsByPath.keys()) allAttrPaths.add(k);
      for (const k of snap.classesByPath.keys()) allClassPaths.add(k);
    }

    for (const p of allTextPaths) {
      const rawSamples = snapshots.map((s) => s.textByPath.get(p) ?? '');
      const uniqueValues = new Set(rawSamples);
      if (uniqueValues.size > 1) {
        if (isProtectedPath(p, protectedPaths)) {
          unstableProtectedFields.add(`dom:${p}`);
        } else {
          volatileDomTextPaths.add(p);
          const nonEmpty = rawSamples.filter((s) => s.length > 0);
          const pattern = buildAnchoredVolatilePattern(nonEmpty);
          if (pattern) {
            volatileTextPatterns.push(pattern);
          }
        }
      }
    }

    for (const p of allAttrPaths) {
      const values = new Set(snapshots.map((s) => s.attrsByPath.get(p) ?? ''));
      if (values.size > 1) {
        if (isProtectedPath(p, protectedPaths)) {
          unstableProtectedFields.add(`dom:${p}`);
        } else {
          volatileDomAttrs.add(p);
        }
      }
    }

    for (const p of allClassPaths) {
      const tokenSets = snapshots.map((s) => s.classesByPath.get(p) ?? new Set<string>());
      const union = new Set<string>();
      for (const set of tokenSets) {
        for (const cls of set) union.add(cls);
      }
      const elementVolatile = new Set<string>();
      for (const cls of union) {
        const presentInAll = tokenSets.every((set) => set.has(cls));
        if (!presentInAll) {
          elementVolatile.add(cls);
        }
      }
      if (elementVolatile.size > 0) {
        volatileClassesByElement.set(p, elementVolatile);
      }
    }

    // 2. Visible text volatility not already covered by DOM text patterns
    //    Only learns anchored patterns for tokens that actually differed across baselines.
    const visibleAfterDom = baselines.map((b) => {
      let txt = normalizeWhitespace(b.visibleText);
      for (const pat of volatileTextPatterns) {
        txt = txt.replace(pat, '<VOLATILE>');
      }
      return txt;
    });
    if (new Set(visibleAfterDom).size > 1) {
      const tokenLists = visibleAfterDom.map((s) => s.split(' ').filter((t) => t.length > 0));
      const firstLen = tokenLists[0]?.length ?? 0;
      if (firstLen > 0 && tokenLists.every((t) => t.length === firstLen)) {
        for (let i = 0; i < firstLen; i += 1) {
          const vals = tokenLists.map((t) => t[i] ?? '');
          if (new Set(vals).size > 1) {
            const prevTok = i > 0 ? tokenLists[0]?.[i - 1] : undefined;
            const nextTok = i + 1 < firstLen ? tokenLists[0]?.[i + 1] : undefined;
            // Require at least one stable neighbor anchor so we never mask globally
            if (prevTok && !prevTok.includes('<VOLATILE>')) {
              const pat = buildAnchoredVolatilePattern(vals);
              if (pat) {
                volatileTextPatterns.push(
                  new RegExp(`${escapeRegexLiteral(prevTok)}\\s+${pat.source}`, 'gi'),
                );
              }
            } else if (nextTok && !nextTok.includes('<VOLATILE>')) {
              const pat = buildAnchoredVolatilePattern(vals);
              if (pat) {
                volatileTextPatterns.push(
                  new RegExp(`${pat.source}\\s+${escapeRegexLiteral(nextTok)}`, 'gi'),
                );
              }
            }
          }
        }
      }
    }

    // 3. JSON API state leaf volatility
    const jsonSnapshots = baselines.map((b) => {
      const leaves = new Map<string, string>();
      collectJsonLeaves(b.apiState, '', leaves);
      return leaves;
    });
    const allJsonPaths = new Set<string>();
    for (const snap of jsonSnapshots) {
      for (const k of snap.keys()) allJsonPaths.add(k);
    }
    for (const p of allJsonPaths) {
      const vals = new Set(jsonSnapshots.map((s) => s.get(p) ?? '<MISSING>'));
      if (vals.size > 1) {
        if (isProtectedPath(p, protectedPaths)) {
          unstableProtectedFields.add(`api:${p}`);
        } else {
          volatileJsonPaths.add(p);
        }
      }
    }
  }

  return {
    volatileDomTextPaths,
    volatileDomAttrs,
    volatileClassesByElement,
    volatileJsonPaths,
    volatileTextPatterns,
    baselineConsoleErrors,
    unstableProtectedFields: Array.from(unstableProtectedFields).sort(),
    protectedPaths,
  };
}

/** Applies ONLY context-scoped baseline-learned volatile patterns to visibleText. */
export function maskVisibleText(text: string, mask: NoiseMask): string {
  let out = normalizeWhitespace(text);
  for (const pattern of mask.volatileTextPatterns) {
    out = out.replace(pattern, '<MASKED>');
  }
  return normalizeWhitespace(out);
}

function maskDomNode(node: DomNodeLike, path: string, mask: NoiseMask): string {
  if (!isElementNode(node)) {
    return '';
  }

  const tag = node.tagName.toLowerCase();
  const attrParts: string[] = [];
  const sortedAttrs = Object.entries(node.attribs).sort(([a], [b]) => a.localeCompare(b));
  const elementVolatileClasses = mask.volatileClassesByElement.get(path);

  for (const [attrName, attrVal] of sortedAttrs) {
    if (attrName === 'class') {
      const stableClasses = attrVal
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0 && !(elementVolatileClasses?.has(t) ?? false))
        .sort();
      if (stableClasses.length > 0) {
        attrParts.push(`class="${stableClasses.join(' ')}"`);
      }
    } else if (mask.volatileDomAttrs.has(`${path}@${attrName}`)) {
      attrParts.push(`${attrName}="<MASKED>"`);
    } else {
      // Preserve raw value verbatim for stable attributes (never globally mask UUIDs/dates!)
      attrParts.push(`${attrName}="${normalizeWhitespace(attrVal)}"`);
    }
  }

  const childTagCounts = new Map<string, number>();
  let textIdx = 0;
  const childParts: string[] = [];

  for (const child of node.children) {
    if (isTextNode(child)) {
      const normalized = normalizeWhitespace(child.data);
      if (normalized.length > 0) {
        const textPath = `${path}#text[${textIdx}]`;
        textIdx += 1;
        childParts.push(mask.volatileDomTextPaths.has(textPath) ? '<MASKED>' : normalized);
      }
    } else if (isElementNode(child)) {
      const childTag = child.tagName.toLowerCase();
      const idx = childTagCounts.get(childTag) ?? 0;
      childTagCounts.set(childTag, idx + 1);
      const childPath = elementLocator(child, path, idx);
      childParts.push(maskDomNode(child, childPath, mask));
    }
  }

  const openTag = attrParts.length > 0 ? `<${tag} ${attrParts.join(' ')}>` : `<${tag}>`;
  return `${openTag}${childParts.join('')}</${tag}>`;
}

/** Produces a canonical, context-masked HTML representation for deterministic DOM diffing. */
export function maskDomHtml(html: string, mask: NoiseMask): string {
  const $ = load(html);
  const rootChildren = $.root().children().toArray() as unknown as DomNodeLike[];
  const rootCounts = new Map<string, number>();
  const parts: string[] = [];

  for (const child of rootChildren) {
    if (isElementNode(child)) {
      const tag = child.tagName.toLowerCase();
      const idx = rootCounts.get(tag) ?? 0;
      rootCounts.set(tag, idx + 1);
      const childPath = elementLocator(child, '', idx);
      parts.push(maskDomNode(child, childPath, mask));
    }
  }

  return parts.join('');
}

/**
 * Recursively masks ONLY volatile JSON paths learned from baselines.
 * Stable strings (including customer UUIDs, appointment dates, prices) are preserved verbatim.
 */
export function maskJsonValue(
  value: unknown,
  mask: NoiseMask,
  path = '',
): unknown {
  if (path.length > 0 && mask.volatileJsonPaths.has(path)) {
    return '<MASKED>';
  }
  if (typeof value === 'string') {
    return normalizeWhitespace(value);
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) => maskJsonValue(item, mask, `${path}[${idx}]`));
  }
  const out: Record<string, unknown> = {};
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  for (const [key, val] of entries) {
    const nextPath = path.length > 0 ? `${path}.${key}` : key;
    out[key] = maskJsonValue(val, mask, nextPath);
  }
  return out;
}
