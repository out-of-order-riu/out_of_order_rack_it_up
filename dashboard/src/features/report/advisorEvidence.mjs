// Apply the same allowlist before each network boundary. No report strings or IDs.
export function advisorEvidence({ coverage, counts, diagnostics, workflow, status }) {
  function count(n) {
    if (!Number.isSafeInteger(n) || n < 0 || n > 1e9) throw new Error('Invalid evidence count');
    return n;
  }
  const pick = (source, keys) => Object.fromEntries(keys.map(key => [key, count(source[key])]));
  if (typeof coverage.known !== 'boolean') throw new Error('Invalid coverage');
  const summary = coverage.known ? {
    known: true, ...pick(coverage, ['journeys', 'evaluated', 'incomplete', 'unevaluated', 'skipped', 'excludedActions']),
  } : { known: false };
  if (summary.known && summary.evaluated + summary.incomplete + summary.unevaluated !== summary.journeys)
    throw new Error('Inconsistent coverage');
  const reliability = workflow?.reliability;
  return {
    coverage: summary,
    counts: pick(counts, ['confirmed', 'suspected', 'unclassified']),
    diagnostics: Object.fromEntries(['flaky', 'inconclusive', 'skippedUnsafe'].map(key =>
      [key, diagnostics[key] == null ? null : count(diagnostics[key])])),
    status: ['Cancelled', 'Incomplete', 'Guided baseline'].includes(status) ? status : null,
    workflow: reliability ? { reliability: {
      status: ['evaluated', 'inconclusive'].includes(reliability.status) ? reliability.status : null,
      ...pick(reliability, ['comparisons', 'ineligible']),
    } } : null,
  };
}
