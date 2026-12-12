import { createHash } from 'node:crypto';
import type { RequestIdentity } from '../contracts.js';
import type { ClassificationResult, ComparisonResult } from './compare.js';
import { normalizeVolatileString } from './noiseMask.js';

function sha256Hex16(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 16);
}

/**
 * Computes a stable, credential-free SHA-256 failure fingerprint (16 hex chars)
 * incorporating:
 * - findingType & violated invariants
 * - evidence flags & UI-stuck reasons
 * - normalized affected state diffs (without raw volatile noise)
 * - affected composite RequestIdentity keys (when provided)
 */
export function computeFailureFingerprint(
  classification: ClassificationResult,
  comparison: ComparisonResult,
  requestIdentities: readonly RequestIdentity[] = [],
): string {
  const flags: string[] = [];
  if (classification.evidence.dataDuplicated) flags.push('dup');
  if (classification.evidence.dataLost) flags.push('lost');
  if (classification.evidence.uiStuck) flags.push('stuck');
  if (classification.evidence.wrongPageEffect) flags.push('wrongPage');
  if (classification.evidence.consoleOnly) flags.push('consoleOnly');
  if (classification.evidence.duplicateSideEffectsConfirmed) flags.push('dupConfirmed');
  flags.sort();

  const stuckReasons = [...comparison.uiStuck.reasons].sort().join(',');
  const invariants = [...classification.violatedInvariants].sort().join(',');

  // Include sorted unique request endpoint signatures (method + normalizedUrl, no secrets)
  const reqSigs = Array.from(
    new Set(requestIdentities.map((id) => `${id.method}:${id.normalizedUrl}`)),
  ).sort();

  const normalizedDiffParts = classification.evidence.diff
    .map((d) => {
      if (d.field === 'console') {
        const cleaned = normalizeVolatileString(d.perturbed)
          .replace(/\b(500|abort|timeout|malformed)\b/gi, '<FAIL_MODE>')
          .trim();
        return `console:${cleaned}`;
      }
      return `${d.field}:${d.baseline}=>${d.perturbed}`;
    })
    .sort();

  const canonicalPayload = [
    `type=${classification.type}`,
    `verdict=${classification.verdict}`,
    `invariants=${invariants}`,
    `flags=${flags.join(',')}`,
    `stuck=${stuckReasons}`,
    `reqs=${reqSigs.join(',')}`,
    `diffs=${normalizedDiffParts.join('||')}`,
  ].join('|');

  return `${classification.type}:${sha256Hex16(canonicalPayload)}`;
}
