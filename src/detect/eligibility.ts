import type { Perturbation, RunResult } from '../contracts.js';
import { assignRequestIdentities } from './requestIdentity.js';

function unambiguousIdentityKeys(run: RunResult): Set<string> {
  const identities = assignRequestIdentities(run.requestTimeline);
  const counts = new Map<string, number>();
  const undifferentiated = new Set<string>();
  for (const identity of identities) {
    const endpoint = `${identity.method} ${identity.normalizedUrl}`;
    counts.set(endpoint, (counts.get(endpoint) ?? 0) + 1);
    if (identity.stepIndex === undefined && identity.bodyFingerprint === undefined && identity.initiator === undefined) {
      undifferentiated.add(endpoint);
    }
  }
  return new Set(identities.filter((identity) => {
    const endpoint = `${identity.method} ${identity.normalizedUrl}`;
    return !undifferentiated.has(endpoint) || counts.get(endpoint) === 1;
  }).map((identity) => identity.key));
}

export function recurringIdentityKeys(reference: RunResult, baselines: readonly RunResult[]): Set<string> {
  const eligible = unambiguousIdentityKeys(reference);
  for (const baseline of baselines) {
    if (baseline === reference) continue;
    const keys = unambiguousIdentityKeys(baseline);
    for (const key of eligible) {
      if (!keys.has(key)) eligible.delete(key);
    }
  }
  return eligible;
}

export function requiredIdentityKeys(
  perturbation: Perturbation,
  reference: RunResult,
  identitiesByIndex: ReadonlyMap<number, string>,
): readonly (string | undefined)[] {
  switch (perturbation.kind) {
    case 'reorder':
      return perturbation.deliveryOrder.map((index) => identitiesByIndex.get(index));
    case 'fail':
    case 'hang':
    case 'navigate-away':
      return [perturbation.requestIdentityKey ?? identitiesByIndex.get(perturbation.requestIndex)];
    case 'duplicate':
      return reference.requestTimeline
        .filter((event) => event.stepIndex === perturbation.stepIndex)
        .map((event) => identitiesByIndex.get(event.index));
    default:
      return [];
  }
}
