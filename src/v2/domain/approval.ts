/**
 * Plan digests and local approval grants. Pure: callers hash file contents and pass the digests in.
 * A grant is made by the developer outside any agent channel and binds to one exact plan digest:
 * any change to the case, the test file, the runner config or the adapter version voids it.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { OpaqueId, Sha256, Slug, Text, type Case } from './schemas.js';

/** Deterministic JSON: object keys sorted at every level, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('canonicalJson: non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export const sha256Hex = (text: string) => createHash('sha256').update(text).digest('hex');

export interface PlanInputs {
  case: Case;
  /** sha256 of the test file's bytes. */
  testFileSha256: string;
  /** sha256 of the Playwright config's bytes. */
  configSha256: string;
  adapterVersion: string;
}

/** The digest every job, attempt, verdict and grant refers to. */
export function planDigest(input: PlanInputs): string {
  return sha256Hex(canonicalJson({
    protocolVersion: 1,
    case: input.case,
    testFileSha256: Sha256.parse(input.testFileSha256),
    configSha256: Sha256.parse(input.configSha256),
    adapterVersion: Text(50).parse(input.adapterVersion),
  }));
}

/** What a case means for comparison across runs: the contract, not its timing, budget or fixture plumbing. */
export function contractDigest(c: Case): string {
  return sha256Hex(canonicalJson({ test: c.test, family: c.family, operations: c.operations, pair: c.pair, assertions: c.assertions, renderSignal: c.renderSignal }));
}

const MAX_GRANT_MS = 30 * 24 * 60 * 60 * 1000;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export const GrantSchema = z.strictObject({
  schemaVersion: z.literal(1),
  grantId: OpaqueId,
  project: Slug,
  projectScope: Sha256.optional(),
  caseId: Slug,
  planDigest: Sha256,
  origin: Text(100),
  grantedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
}).superRefine((g, ctx) => {
  const span = Date.parse(g.expiresAt) - Date.parse(g.grantedAt);
  if (!(span > 0 && span <= MAX_GRANT_MS)) ctx.addIssue({ code: 'custom', path: ['expiresAt'], message: 'a grant lasts more than 0 and at most 30 days' });
  if (!isLoopbackOrigin(g.origin)) ctx.addIssue({ code: 'custom', path: ['origin'], message: 'grants cover loopback origins only' });
});
export type Grant = z.infer<typeof GrantSchema>;

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK.has(u.hostname) && u.origin === origin;
  } catch {
    return false;
  }
}

export type GrantCheck = { ok: true } | { ok: false; reason: 'invalid' | 'wrong-project' | 'wrong-case' | 'plan-changed' | 'wrong-origin' | 'not-yet-valid' | 'expired' };

/** Is this grant valid for exactly this run? Any mismatch refuses; nothing is inferred. */
export function checkGrant(input: unknown, want: { project: string; projectScope?: string; caseId: string; planDigest: string; origin: string; now: Date }): GrantCheck {
  const parsed = GrantSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid' };
  const g = parsed.data;
  if (g.project !== want.project || g.projectScope !== want.projectScope) return { ok: false, reason: 'wrong-project' };
  if (g.caseId !== want.caseId) return { ok: false, reason: 'wrong-case' };
  if (g.planDigest !== want.planDigest) return { ok: false, reason: 'plan-changed' };
  if (g.origin !== want.origin) return { ok: false, reason: 'wrong-origin' };
  const t = want.now.getTime();
  if (t < Date.parse(g.grantedAt)) return { ok: false, reason: 'not-yet-valid' };
  if (t >= Date.parse(g.expiresAt)) return { ok: false, reason: 'expired' };
  return { ok: true };
}
