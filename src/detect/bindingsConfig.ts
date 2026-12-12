import { readFile, stat } from 'node:fs/promises';
import { load } from 'cheerio';
import type {
  InputOutputBinding,
  Journey,
  JourneyTemplate,
  RunResult,
} from '../contracts.js';

export interface DeclarativeBindingMatch {
  readonly templates?: readonly JourneyTemplate[];
  readonly controlSelector: string;
  readonly controlLabel?: string;
  readonly pagePaths?: readonly string[];
}

export type DeclarativeExtractor =
  | {
      readonly kind: 'dom-attribute';
      readonly selector: string;
      readonly attribute: string;
      readonly trim?: boolean;
    }
  | {
      readonly kind: 'dom-text';
      readonly selector: string;
      readonly trim?: boolean;
    }
  | {
      readonly kind: 'url-param';
      readonly param: string;
    }
  | {
      readonly kind: 'api-field';
      readonly probe: string;
      readonly path: readonly string[];
    };

export interface DeclarativeBindingSpec {
  readonly id: string;
  readonly description: string;
  readonly match: DeclarativeBindingMatch;
  readonly extract: DeclarativeExtractor;
}

export interface DeclarativeBindingsFile {
  readonly version: 1;
  readonly inputOutputBindings: readonly DeclarativeBindingSpec[];
}

const MAX_BINDINGS_FILE_BYTES = 1024 * 1024;
const MAX_BINDINGS_COUNT = 50;
const MAX_SELECTOR_LENGTH = 256;
const MAX_TEXT_LENGTH = 512;
const BINDING_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/;

const VALID_TEMPLATES = new Set<JourneyTemplate>([
  'rapid-reinput',
  'click-then-navigate',
  'parallel-actions',
  'repeat-click',
  'failure',
  'hung-request',
  'navigate-away',
]);

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      throw new Error(`Invalid bindings config at ${path}: unsupported property "${key}"`);
    }
  }
}

function readNonEmptyString(
  value: unknown,
  path: string,
  maxLength = MAX_TEXT_LENGTH,
): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid bindings config at ${path}: expected string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`Invalid bindings config at ${path}: expected non-empty string`);
  }
  if (value.length > maxLength) {
    throw new Error(`Invalid bindings config at ${path}: exceeds max length ${maxLength}`);
  }
  if (hasControlChars(value)) {
    throw new Error(`Invalid bindings config at ${path}: control characters are not allowed`);
  }
  return trimmed;
}

function readOptionalBoolean(value: unknown, path: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid bindings config at ${path}: expected boolean`);
  }
  return value;
}

function validateCssSelector(value: unknown, path: string): string {
  const selector = readNonEmptyString(value, path, MAX_SELECTOR_LENGTH);
  try {
    load('')(selector);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid bindings config at ${path}: invalid CSS selector "${selector}" (${msg})`);
  }
  return selector;
}

function parseMatch(raw: unknown, path: string): DeclarativeBindingMatch {
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid bindings config at ${path}: expected object`);
  }
  assertAllowedKeys(
    raw,
    ['templates', 'controlSelector', 'controlLabel', 'pagePaths'],
    path,
  );

  const controlSelector = validateCssSelector(raw.controlSelector, `${path}.controlSelector`);

  let controlLabel: string | undefined;
  if (raw.controlLabel !== undefined) {
    controlLabel = readNonEmptyString(raw.controlLabel, `${path}.controlLabel`, MAX_SELECTOR_LENGTH);
  }

  let templates: JourneyTemplate[] | undefined;
  if (raw.templates !== undefined) {
    if (!Array.isArray(raw.templates) || raw.templates.length === 0) {
      throw new Error(`Invalid bindings config at ${path}.templates: expected non-empty array`);
    }
    templates = raw.templates.map((entry, idx) => {
      const val = readNonEmptyString(entry, `${path}.templates[${idx}]`, 64);
      if (!VALID_TEMPLATES.has(val as JourneyTemplate)) {
        throw new Error(
          `Invalid bindings config at ${path}.templates[${idx}]: unsupported journey template "${val}"`,
        );
      }
      return val as JourneyTemplate;
    });
  }

  let pagePaths: string[] | undefined;
  if (raw.pagePaths !== undefined) {
    if (!Array.isArray(raw.pagePaths) || raw.pagePaths.length === 0) {
      throw new Error(`Invalid bindings config at ${path}.pagePaths: expected non-empty array`);
    }
    pagePaths = raw.pagePaths.map((entry, idx) => {
      const p = readNonEmptyString(entry, `${path}.pagePaths[${idx}]`, MAX_SELECTOR_LENGTH);
      if (!p.startsWith('/') || p.includes('?') || p.includes('#') || /\s/.test(p)) {
        throw new Error(
          `Invalid bindings config at ${path}.pagePaths[${idx}]: expected pathname starting with "/" without query/hash/whitespace`,
        );
      }
      return p;
    });
  }

  return {
    controlSelector,
    ...(controlLabel !== undefined ? { controlLabel } : {}),
    ...(templates !== undefined ? { templates } : {}),
    ...(pagePaths !== undefined ? { pagePaths } : {}),
  };
}

function parseExtractor(raw: unknown, path: string): DeclarativeExtractor {
  if (!isPlainRecord(raw)) {
    throw new Error(`Invalid bindings config at ${path}: expected object`);
  }
  const kind = readNonEmptyString(raw.kind, `${path}.kind`, 64);

  switch (kind) {
    case 'dom-attribute': {
      assertAllowedKeys(raw, ['kind', 'selector', 'attribute', 'trim'], path);
      const selector = validateCssSelector(raw.selector, `${path}.selector`);
      const attribute = readNonEmptyString(raw.attribute, `${path}.attribute`, 128);
      if (/\s/.test(attribute)) {
        throw new Error(`Invalid bindings config at ${path}.attribute: whitespace not allowed`);
      }
      const trim = readOptionalBoolean(raw.trim, `${path}.trim`);
      return {
        kind: 'dom-attribute',
        selector,
        attribute,
        ...(trim !== undefined ? { trim } : {}),
      };
    }
    case 'dom-text': {
      assertAllowedKeys(raw, ['kind', 'selector', 'trim'], path);
      const selector = validateCssSelector(raw.selector, `${path}.selector`);
      const trim = readOptionalBoolean(raw.trim, `${path}.trim`);
      return {
        kind: 'dom-text',
        selector,
        ...(trim !== undefined ? { trim } : {}),
      };
    }
    case 'url-param': {
      assertAllowedKeys(raw, ['kind', 'param'], path);
      const param = readNonEmptyString(raw.param, `${path}.param`, 128);
      return { kind: 'url-param', param };
    }
    case 'api-field': {
      assertAllowedKeys(raw, ['kind', 'probe', 'path'], path);
      const probe = readNonEmptyString(raw.probe, `${path}.probe`, MAX_SELECTOR_LENGTH);
      if (!Array.isArray(raw.path) || raw.path.length === 0) {
        throw new Error(`Invalid bindings config at ${path}.path: expected non-empty array`);
      }
      const segments = raw.path.map((seg, idx) => {
        const segment = readNonEmptyString(seg, `${path}.path[${idx}]`, 128);
        if (FORBIDDEN_PATH_SEGMENTS.has(segment)) {
          throw new Error(
            `Invalid bindings config at ${path}.path[${idx}]: forbidden property segment "${segment}"`,
          );
        }
        return segment;
      });
      return { kind: 'api-field', probe, path: segments };
    }
    default:
      throw new Error(`Invalid bindings config at ${path}.kind: unsupported extractor "${kind}"`);
  }
}

/**
 * Parses and strictly validates a declarative semantic bindings configuration object.
 * Rejects unknown properties, invalid CSS selectors, duplicate IDs, and unsafe paths.
 */
export function parseBindingsConfig(raw: unknown): DeclarativeBindingsFile {
  if (!isPlainRecord(raw)) {
    throw new Error('Invalid bindings config: root must be a JSON object');
  }
  assertAllowedKeys(raw, ['version', 'inputOutputBindings'], 'root');

  if (raw.version !== 1) {
    throw new Error('Invalid bindings config: "version" must be 1');
  }
  if (!Array.isArray(raw.inputOutputBindings) || raw.inputOutputBindings.length === 0) {
    throw new Error('Invalid bindings config: "inputOutputBindings" must be a non-empty array');
  }
  if (raw.inputOutputBindings.length > MAX_BINDINGS_COUNT) {
    throw new Error(
      `Invalid bindings config: at most ${MAX_BINDINGS_COUNT} bindings are allowed`,
    );
  }

  const seenIds = new Set<string>();
  const specs: DeclarativeBindingSpec[] = raw.inputOutputBindings.map((entry, idx) => {
    const path = `inputOutputBindings[${idx}]`;
    if (!isPlainRecord(entry)) {
      throw new Error(`Invalid bindings config at ${path}: expected object`);
    }
    assertAllowedKeys(entry, ['id', 'description', 'match', 'extract'], path);

    const id = readNonEmptyString(entry.id, `${path}.id`, 80);
    if (!BINDING_ID_PATTERN.test(id)) {
      throw new Error(
        `Invalid bindings config at ${path}.id: "${id}" must match ${BINDING_ID_PATTERN.source}`,
      );
    }
    if (seenIds.has(id)) {
      throw new Error(`Invalid bindings config at ${path}.id: duplicate binding id "${id}"`);
    }
    seenIds.add(id);

    const description = readNonEmptyString(entry.description, `${path}.description`);
    const match = parseMatch(entry.match, `${path}.match`);
    const extract = parseExtractor(entry.extract, `${path}.extract`);

    return { id, description, match, extract };
  });

  return { version: 1, inputOutputBindings: specs };
}

function normalizeExtractedValue(raw: string | undefined, shouldTrim: boolean): string | undefined {
  if (raw === undefined) return undefined;
  const normalized = shouldTrim ? raw.trim() : raw;
  return normalized.length > 0 ? normalized : undefined;
}

function extractApiField(
  run: RunResult,
  probe: string,
  path: readonly string[],
): string | undefined {
  if (!Object.hasOwn(run.apiState, probe)) return undefined;
  let current: unknown = run.apiState[probe];
  for (const segment of path) {
    if (FORBIDDEN_PATH_SEGMENTS.has(segment)) return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined;
      }
      current = current[index];
    } else if (isPlainRecord(current) && Object.hasOwn(current, segment)) {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  if (typeof current === 'string') {
    return current.length > 0 ? current : undefined;
  }
  if (typeof current === 'number' && Number.isFinite(current)) {
    return String(current);
  }
  return undefined;
}

/**
 * Compiles one validated declarative binding specification into an engine `InputOutputBinding`.
 * Enforces strict journey template, page pathname, and single-control step scoping.
 */
export function compileInputOutputBinding(spec: DeclarativeBindingSpec): InputOutputBinding {
  const allowedTemplates = new Set<JourneyTemplate>(spec.match.templates ?? ['rapid-reinput']);
  const allowedPaths = spec.match.pagePaths ? new Set<string>(spec.match.pagePaths) : undefined;
  const { controlSelector, controlLabel } = spec.match;
  const { extract } = spec;

  return {
    id: spec.id,
    description: spec.description,
    appliesTo: (journey: Journey): boolean => {
      if (!allowedTemplates.has(journey.template)) {
        return false;
      }
      if (allowedPaths) {
        let pathname: string;
        try {
          pathname = new URL(journey.pageUrl).pathname;
        } catch {
          return false;
        }
        if (!allowedPaths.has(pathname)) {
          return false;
        }
      }
      const valueSteps = journey.steps.filter(
        (step) =>
          (step.action === 'input' || step.action === 'click') &&
          typeof step.value === 'string' &&
          step.value.length > 0,
      );
      if (valueSteps.length < 2) {
        return false;
      }
      // Require every value-carrying step in the journey to belong to the bound control
      // so multi-control journeys cannot mix values across different inputs.
      return valueSteps.every(
        (step) =>
          step.selector === controlSelector &&
          (controlLabel === undefined || step.label === controlLabel),
      );
    },
    extractRenderedValue: (run: RunResult): string | undefined => {
      switch (extract.kind) {
        case 'dom-attribute': {
          if (!run.domHtml) return undefined;
          const $ = load(run.domHtml);
          const element = $(extract.selector).first();
          if (element.length === 0) return undefined;
          return normalizeExtractedValue(element.attr(extract.attribute), extract.trim ?? true);
        }
        case 'dom-text': {
          if (!run.domHtml) return undefined;
          const $ = load(run.domHtml);
          const element = $(extract.selector).first();
          if (element.length === 0) return undefined;
          return normalizeExtractedValue(element.text(), extract.trim ?? true);
        }
        case 'url-param': {
          try {
            const parsed = new URL(run.finalUrl);
            const raw = parsed.searchParams.get(extract.param);
            return raw !== null && raw.length > 0 ? raw : undefined;
          } catch {
            return undefined;
          }
        }
        case 'api-field':
          return extractApiField(run, extract.probe, extract.path);
      }
    },
  };
}

/** Compiles all validated declarative bindings from a parsed configuration file. */
export function compileInputOutputBindings(config: DeclarativeBindingsFile): InputOutputBinding[] {
  return config.inputOutputBindings.map(compileInputOutputBinding);
}

/**
 * Reads, validates, and compiles a declarative semantic bindings JSON file from disk.
 * Enforces regular-file status and size cap before parsing JSON.
 */
export async function loadBindingsFile(filePath: string): Promise<InputOutputBinding[]> {
  const fileStat = await stat(filePath);
  if (!fileStat.isFile()) {
    throw new Error(`Bindings path is not a regular file: ${filePath}`);
  }
  if (fileStat.size > MAX_BINDINGS_FILE_BYTES) {
    throw new Error(
      `Bindings file exceeds ${MAX_BINDINGS_FILE_BYTES} bytes limit: ${filePath}`,
    );
  }
  const text = await readFile(filePath, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in bindings file "${filePath}": ${msg}`);
  }
  const parsed = parseBindingsConfig(raw);
  return compileInputOutputBindings(parsed);
}
