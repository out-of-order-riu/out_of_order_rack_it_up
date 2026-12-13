export type Sample = {
  reference: string; disposition: string; baselineIssue?: string; eligibilityIssue?: string; stop?: string;
  completedComparisons: number | null; ineligible: number | null; trials: number | null;
};
type Detail = { reasons: Record<string, number>; samples: Sample[]; omitted: number };
export type Evidence = {
  coverage: import('./report').CoverageSummary;
  counts: { confirmed: number; suspected: number; unclassified: number };
  modules?: Record<string, {status: string}>;
  accessibility?: {
    violatedRules: number; incomplete: number; source?: 'axe-core'; scope?: string;
    rulesWithViolations?: { id: string; impact?: string; count?: number }[];
  };
  workflow: { reliability: { status: string | null; comparisons: number; ineligible: number } } | null;
  diagnostics: Record<string, number | null>;
  status: string | null;
  detail?: Detail;
};
export function advisorEvidence(input: unknown): Evidence;
export function projectJourneys(rows?: NonNullable<import('./report').Report['detection']>['outcomes']): {
  mapping?: Record<string,string>; detail?: Detail;
};
export function contextText(value: string): string;

export function priorities(evidence: Evidence): { reference: string; category: string; basis: string }[];
