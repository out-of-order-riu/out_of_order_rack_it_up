export const V2_STAGES = [
  'requested',
  'supported',
  'reached',
  'control-valid',
  'intervention-verified',
  'evaluated',
  'confirmed',
] as const;

export type V2Stage = (typeof V2_STAGES)[number];

export const V2_ROLES = [
  'native',
  'control',
  'treatment',
  'sham',
  'confirm-control',
  'confirm-treatment',
] as const;

export type V2Role = (typeof V2_ROLES)[number];

export const V2_DISPOSITIONS = [
  'confirmed',
  'intermittent',
  'timing-sensitive',
  'suspected',
  'no-violation-observed',
  'inapplicable',
  'inconclusive',
] as const;

export type V2Disposition = (typeof V2_DISPOSITIONS)[number];

export type V2RoleCount = { run: number; valid: number; violated: number };

export type V2ProjectedCase = {
  caseId: string;
  disposition: V2Disposition;
  stoppedAt: V2Stage | null;
  code: string | null;
  counts: Record<V2Role, V2RoleCount> | null;
};

export type V2ProjectedResults = {
  state: string;
  funnel: {
    stages: Record<V2Stage, number>;
    stops: Record<string, number>;
  };
  cases: V2ProjectedCase[];
};

export const V2_STAGE_DESCRIPTIONS: Record<V2Stage, string> = {
  requested: 'Cases included in the run manifest',
  supported: 'Cases with supported family and bindings',
  reached: 'Cases where target route and actions loaded',
  'control-valid': 'Cases with valid baseline control attempts',
  'intervention-verified': 'Cases where perturbation applied as intended',
  evaluated: 'Cases completing control and treatment evaluation',
  confirmed: 'Cases reproducing violation cleanly under confirmation',
};

export const V2_DISPOSITION_INFO: Record<
  V2Disposition,
  { label: string; tone: 'red' | 'blue' | 'amber' | 'neutral'; summary: string }
> = {
  confirmed: {
    label: 'Confirmed',
    tone: 'red',
    summary:
      'Violation occurred under reordered intervention and reproduced cleanly in confirmation runs while control and matched-delay (sham) controls passed.',
  },
  intermittent: {
    label: 'Intermittent',
    tone: 'amber',
    summary:
      'Violation appeared during initial treatment, but did not reproduce consistently across confirmation attempts.',
  },
  'timing-sensitive': {
    label: 'Timing-sensitive',
    tone: 'amber',
    summary:
      'Violation occurred under intervention, but the matched-delay (sham) control also failed. Failure cannot be attributed solely to request ordering.',
  },
  suspected: {
    label: 'Suspected',
    tone: 'amber',
    summary:
      'Observed divergence or partial signal without full confirmed rule evidence; inspect attempts and logs before drawing conclusions.',
  },
  'no-violation-observed': {
    label: 'No violation observed',
    tone: 'blue',
    summary:
      'Evaluated through valid control and treatment attempts with no invariant violation observed (clean / fixed behavior within tested schedule).',
  },
  inapplicable: {
    label: 'Inapplicable (abstained)',
    tone: 'neutral',
    summary:
      'Abstained before evaluation because the case is inapplicable to this perturbation mechanism.',
  },
  inconclusive: {
    label: 'Inconclusive (abstained)',
    tone: 'neutral',
    summary:
      'Abstained before evaluation because a required condition was not met. The recorded stop code says which one.',
  },
};

const STOP_EXPLANATIONS: Record<string, string> = {
  EARLIER_CANCELLED_BY_APP:
    'The application cancelled or aborted the earlier request itself (for example via AbortController), so the target race cannot occur.',
  NO_OVERLAP:
    'Requests did not overlap in flight during baseline control attempts, preventing an ordering comparison.',
  TARGET_NOT_AUTHORIZED:
    'No valid local approval for this exact plan and loopback target, so nothing ran. Approve the case in a terminal with outoforder test approve.',
};

export function describeStopCode(code: string | null): string | null {
  if (!code) return null;
  return (
    STOP_EXPLANATIONS[code] ??
    `Stopped with recorded code ${code.replaceAll('_', ' ').toLowerCase()}.`
  );
}

export function describeDisposition(disposition: string) {
  if (disposition in V2_DISPOSITION_INFO) {
    return V2_DISPOSITION_INFO[disposition as V2Disposition];
  }
  return {
    label: disposition,
    tone: 'neutral' as const,
    summary: 'Recorded disposition from V2 projection.',
  };
}

export function formatEvaluatedDenominator(stages: Record<string, number>) {
  const requested = stages.requested ?? 0;
  const evaluated = stages.evaluated ?? 0;
  if (!Number.isSafeInteger(requested) || requested <= 0) {
    return {
      available: false,
      headline: 'Evaluated denominator unavailable (0 requested)',
      missingText: 'not-evaluated count unavailable',
    };
  }
  // Abstentions (inapplicable, inconclusive) have verdicts; they are not missing, only not evaluated.
  const notEvaluated = Math.max(0, requested - evaluated);
  return {
    available: true,
    headline: `${evaluated} of ${requested} evaluated`,
    missingText: `${notEvaluated} not evaluated`,
  };
}

export function describeShamControl(sham: V2RoleCount | undefined) {
  if (!sham || sham.valid === 0) {
    const run = sham?.run ?? 0;
    return {
      available: false,
      failed: false,
      headline: `Matched delay (sham): unavailable (${run} run, 0 valid)`,
      explanation:
        'No valid matched-delay (sham) control attempt was recorded. Without a valid sham control, delay sensitivity cannot be ruled out.',
    };
  }
  if (sham.violated > 0) {
    return {
      available: true,
      failed: true,
      headline: `Matched delay (sham): ${sham.violated} violation${sham.violated === 1 ? '' : 's'} in ${sham.valid} valid attempts (${sham.run} run)`,
      explanation:
        'If a matched-delay control also fails, the failure cannot be attributed solely to request ordering.',
    };
  }
  return {
    available: true,
    failed: false,
    headline: `Matched delay (sham): 0 violations in ${sham.valid} valid attempts (${sham.run} run)`,
    explanation:
      'Matched-delay control completed without violating the assertion. If a matched-delay control also fails, a failure cannot be attributed solely to ordering.',
  };
}

export function validateV2Results(value: unknown): V2ProjectedResults {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('V2 results payload must be an object.');
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.state !== 'string' || !obj.state.trim()) {
    throw new Error('V2 results missing state.');
  }
  const funnel = obj.funnel as Record<string, unknown> | undefined;
  if (!funnel || typeof funnel !== 'object' || Array.isArray(funnel)) {
    throw new Error('V2 results missing funnel.');
  }
  const stages = funnel.stages as Record<string, unknown> | undefined;
  const stops = funnel.stops as Record<string, unknown> | undefined;
  if (!stages || typeof stages !== 'object' || !stops || typeof stops !== 'object') {
    throw new Error('V2 funnel stages or stops missing.');
  }
  for (const stage of V2_STAGES) {
    const n = stages[stage];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
      throw new Error(`Invalid funnel count for stage "${stage}".`);
    }
  }
  for (const [code, n] of Object.entries(stops)) {
    if (!code || typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
      throw new Error(`Invalid funnel stop count for "${code}".`);
    }
  }
  if (!Array.isArray(obj.cases)) {
    throw new Error('V2 results missing cases array.');
  }
  const seen = new Set<string>();
  for (const row of obj.cases) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error('Invalid V2 case entry.');
    }
    const c = row as Record<string, unknown>;
    if (typeof c.caseId !== 'string' || !c.caseId || seen.has(c.caseId)) {
      throw new Error('Duplicate or missing V2 caseId.');
    }
    seen.add(c.caseId);
    if (typeof c.disposition !== 'string' || !(V2_DISPOSITIONS as readonly string[]).includes(c.disposition)) {
      throw new Error(`Invalid V2 disposition for ${c.caseId}.`);
    }
    if (c.stoppedAt !== null && (typeof c.stoppedAt !== 'string' || !(V2_STAGES as readonly string[]).includes(c.stoppedAt))) {
      throw new Error(`Invalid stoppedAt stage for ${c.caseId}.`);
    }
    if (c.code !== null && typeof c.code !== 'string') {
      throw new Error(`Invalid stop code for ${c.caseId}.`);
    }
    if (c.counts !== null) {
      const counts = c.counts as Record<string, unknown>;
      if (!counts || typeof counts !== 'object') {
        throw new Error(`Invalid counts for ${c.caseId}.`);
      }
      for (const role of V2_ROLES) {
        const rc = counts[role] as Record<string, unknown> | undefined;
        if (!rc || typeof rc !== 'object') {
          throw new Error(`Missing role counts "${role}" for ${c.caseId}.`);
        }
        const { run, valid, violated } = rc;
        if (
          typeof run !== 'number' || !Number.isSafeInteger(run) || run < 0 ||
          typeof valid !== 'number' || !Number.isSafeInteger(valid) || valid < 0 ||
          typeof violated !== 'number' || !Number.isSafeInteger(violated) || violated < 0 ||
          run < valid || valid < violated
        ) {
          throw new Error(`Invalid role count values for ${c.caseId}.${role}.`);
        }
      }
    }
  }
  return obj as unknown as V2ProjectedResults;
}
