const dispositions = ['no-correctness-checks','baseline-unusable','unsafe','partial','not-started','evaluated'];
const fields = {
  disposition: dispositions,
  baselineIssue: ['execution-failed','unstable-state','invalid-timing'],
  eligibilityIssue: ['no-request-pair','nonrecurring-request'],
  stop: ['deadline','cancelled','unsafe-overlap','budget'],
};
const cap = 6;

function count(n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 1e9) throw new Error('Invalid evidence count');
  return n;
}

function journey(row, index) {
  const sample = { reference: 'J' + (index + 1) };
  for (const [field, options] of Object.entries(fields)) {
    if (field !== 'disposition' && row[field] == null) continue;
    if (!options.includes(row[field])) throw new Error('Invalid journey category');
    sample[field] = row[field];
  }
  for (const field of ['completedComparisons','ineligible','trials']) {
    sample[field] = row[field] == null ? null : count(row[field]);
  }
  return sample;
}

// Count every row before sampling. Keep the link to the original ID in the browser.
export function projectJourneys(rows) {
  if (!rows) return {};
  const reasons = {}, first = new Map(), mapping = {};
  rows.forEach((row, index) => {
    const sample = journey(row, index);
    for (const field of Object.keys(fields)) {
      const reason = sample[field];
      if (reason) reasons[reason] = (reasons[reason] ?? 0) + 1;
    }
    if (!first.has(sample.disposition)) first.set(sample.disposition, index);
    if (sample.eligibilityIssue && !first.has(sample.eligibilityIssue)) first.set(sample.eligibilityIssue, index);
  });
  // Keep a representative of each specific request blocker even if it occurs late.
  const indices = new Set();
  for (const key of [...fields.eligibilityIssue, ...dispositions]) {
    if (indices.size < cap && first.has(key)) indices.add(first.get(key));
  }
  for (let i = 0; i < rows.length && indices.size < cap; i++) indices.add(i);
  const samples = [...indices].map(i => {
    const sample = journey(rows[i], i);
    mapping[sample.reference] = rows[i].journeyId;
    return sample;
  });
  return { mapping, detail: { reasons, samples, omitted: rows.length - samples.length } };
}

function validateDetail({ reasons, samples, omitted }, coverage) {
  if (!coverage.known || !Array.isArray(samples) || samples.length !== Math.min(cap, coverage.journeys) ||
      count(omitted) + samples.length !== coverage.journeys) throw Error();
  const safe = {};
  for (const key of Object.values(fields).flat()) {
    if (Object.hasOwn(reasons,key)) {
      safe[key] = count(reasons[key]);
      if (safe[key] > coverage.journeys) throw Error();
    }
  }
  if (dispositions.reduce((sum,key) => sum + (safe[key] ?? 0),0) !== coverage.journeys ||
      (safe.evaluated ?? 0) !== coverage.evaluated || (safe.partial ?? 0) !== coverage.incomplete) throw Error();
  const seen = new Set(), remaining = { ...safe };
  const clean = samples.map(row => {
    const ref = row.reference;
    if (typeof ref !== 'string' || !/^J[1-9]\d{0,9}$/.test(ref) || +ref.slice(1) > coverage.journeys || seen.has(ref)) throw Error();
    seen.add(ref);
    const sample = journey(row, +ref.slice(1)-1);
    for (const key of Object.keys(fields)) if (sample[key] && !(remaining[sample[key]]-- > 0)) throw Error();
    return sample;
  });
  return { reasons: safe, samples: clean, omitted };
}

export function contextText(value) {
  if (typeof value !== 'string' || value.length > 360 ||
      /[^\p{L}\p{N} .,?!'’()\-]|\b(?:password|secret|token|authorization|cookie|bearer|api key|ignore (?:all |previous |prior )?instructions|ignore previous|system prompt|execute|curl|sudo|powershell|npm|npx|wget|bash|python|cmd|headers?|credentials?|selector|localhost|https?)\b|\w{32}|\w+\.\w{2,}/iu.test(value))
    throw Error('Use up to 360 characters of plain language without links, credentials or commands.');
  return value.trim();
}

const knownRules = ['button-name','image-alt','label','link-name','document-title','html-has-lang'];
function auditSummary(audit) {
  const rows = audit.violations ?? audit.rulesWithViolations ?? [];
  const violatedRules = count(Array.isArray(audit.violations) ? rows.length : audit.violatedRules);
  if (!Array.isArray(rows) || rows.length > knownRules.length || rows.length > violatedRules) throw Error();
  const rulesWithViolations = [];
  for (const row of rows) {
    if (!knownRules.includes(row?.id)) continue;
    if (rulesWithViolations.some(rule => rule.id === row.id)) throw Error();
    rulesWithViolations.push({
      id: row.id,
      ...(['minor','moderate','serious','critical'].includes(row.impact) && { impact: row.impact }),
      ...(row.count != null && { count: count(row.count) }),
    });
  }
  const scope = ['independent page load, main document','separate guided replay, main document'];
  return {
    violatedRules, incomplete: count(audit.incomplete),
    ...(audit.source === 'axe-core' && { source: 'axe-core' }),
    ...(scope.includes(audit.scope) && { scope: audit.scope }),
    ...(rulesWithViolations.length && { rulesWithViolations }),
  };
}

// Apply the same allowlist before each network boundary.
export function advisorEvidence(input) {
  const { coverage, counts, diagnostics, workflow, status } = input.testing ?? input;
  const { modules, accessibility } = input;
  const pick = (source, keys) => Object.fromEntries(keys.map(key => [key, count(source[key])]));
  if (typeof coverage.known !== 'boolean') throw new Error('Invalid coverage');
  const summary = coverage.known ? {
    known: true, ...pick(coverage, ['journeys', 'evaluated', 'incomplete', 'unevaluated', 'skipped', 'excludedActions']),
  } : { known: false };
  if (summary.known && summary.evaluated + summary.incomplete + summary.unevaluated !== summary.journeys)
    throw new Error('Inconsistent coverage');
  const reliability = workflow?.reliability;
  function outcome(name) {
    const value = modules[name]?.status;
    if (!['not-requested', 'unsupported', 'inconclusive', 'failed', 'partial', 'completed'].includes(value))
      throw new Error('Invalid module outcome');
    return [name, { status: value }];
  }
  return {
    ...(modules != null && { modules: Object.fromEntries(['workflow', 'reliability', 'accessibility'].map(outcome)) }),
    ...(accessibility != null && modules?.accessibility?.status !== 'not-requested' &&
      { accessibility: auditSummary(accessibility) }),
    coverage: summary,
    ...(input.detail && { detail: validateDetail(input.detail, summary) }),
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
