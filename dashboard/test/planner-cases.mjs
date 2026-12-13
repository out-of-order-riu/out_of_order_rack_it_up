import gapReport from '../../samples/qa-coverage-gap.json' with { type: 'json' };
import { normalizeReport } from '../src/features/report/report.ts';
import { buildAgentEvidence } from '../src/features/report/agentEvidence.ts';
import { advisorEvidence, projectJourneys } from '../src/features/report/advisorEvidence.mjs';

export function fromReport(value) {
  const report = normalizeReport([{ name: 'detection-report.json', value }]);
  return advisorEvidence({
    ...JSON.parse(buildAgentEvidence(report).json),
    detail: projectJourneys(report.detection?.outcomes).detail,
  });
}

const example = disposition => fromReport({
  findings: [], coverage: { journeys: [{ journeyId: 'local-only', disposition, completedComparisons: 0 }] },
});
const missing = fromReport(gapReport);
export const plannerCases = {
  missing,
  baseline: example('baseline-unusable'),
  music: { ...missing, includeContext: true,
    context: 'Music streaming application. Searching songs should display only matching tracks. The latest query should determine the visible results.' },
  accessibility: {
    ...fromReport({ findings: [], modules: {
      workflow: { status: 'not-requested' }, reliability: { status: 'not-requested' }, accessibility: { status: 'completed' },
    } }),
    accessibility: { violatedRules: 1, incomplete: 0 },
  },
};
