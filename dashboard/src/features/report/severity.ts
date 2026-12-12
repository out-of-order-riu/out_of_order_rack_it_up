export const severities = ['Critical', 'High', 'Medium', 'Low'] as const;
export type Severity = typeof severities[number];

// Only named correctness rules establish the impact shown in the product.
const ruleSeverity: Record<string, Severity> = {
  'mutation-idempotency-isolated-backend': 'Critical',
  'stale-overwrite': 'Critical',
  'lost-data': 'Critical',
  'duplicate-data': 'Critical',
  'ui-recovery-on-http-failure': 'High',
  'ui-remains-interactive-during-hung-request': 'High',
  'ui-remains-responsive-on-duplicate-submit': 'High',
  'ui-remains-responsive-under-reordering': 'High',
  'no-unhandled-exception-on-http-failure': 'High',
  'no-unhandled-exception-after-navigate-away': 'High',
  'no-unhandled-exception-on-repeatable-action': 'High',
  'no-unhandled-exception-on-duplicate-submit': 'High',
  'no-unhandled-exception-under-reordering': 'High',
  'no-crash-on-hung-request': 'High',
  'stuck-ui': 'High',
  'uncaught-error': 'High',
  'wrong-page-effect': 'Medium',
  'no-stale-effect-after-navigate-away': 'Medium',
  'console-only': 'Low',
};

export function scoreSeverity(classification: string, rules: readonly string[]): Severity | undefined {
  if (classification !== 'confirmed') return undefined;
  return severities.find(severity => rules.some(rule => ruleSeverity[rule] === severity));
}
