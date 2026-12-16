import { useMemo } from 'react';
import { buildAgentEvidence } from './agentEvidence';
import { severities, type CoverageSummary, type Finding, type Report } from './report';
import { FindingCard } from '../../components/FindingCard';
import { AgentExport } from './AgentExport';
import { AiInsights } from './AiInsights';
import { Advisor } from './Advisor';

const moduleNames = [['workflow', 'Guided workflow'], ['reliability', 'Async reliability'], ['accessibility', 'Accessibility']] as const;
const moduleText = {
  completed: 'Completed', partial: 'Partially evaluated', unsupported: 'Unsupported',
  inconclusive: 'Inconclusive', failed: 'Failed', 'not-requested': 'Not requested',
};

const scopeMethods = {
  localhost: 'local development host',
  'well-known': 'verification file',
  'meta-tag': 'verification meta tag',
};

export function ReportView({ report, open }: { report: Report; open: (finding: Finding) => void }) {
  const evidence = useMemo(() => buildAgentEvidence(report), [report]);
  const { scope, exploration, detection, confirmed, suspected, unclassified } = report;
  const counts = [...report.counts, report.unscored];
  // Accessibility-only runs never request the async detector, so "coverage not recorded" would be misleading.
  const a11yOnly = detection?.modules?.workflow.status === 'not-requested' && detection.modules.reliability.status === 'not-requested';
  const audit = detection?.accessibility;
  return <>
    <div className="report-meta panel">
      <p className="section-label">Target</p>
      <p className="target">{report.target ?? 'Target not recorded in this import'}</p>
      <p>{scope ? `Verified via ${scopeMethods[scope.method]}` : 'Scope verification unavailable. Include scope.json from the same scan to see the verified target.'}</p>
      {scope && <p className="muted">Scope verified <time dateTime={scope.verifiedAt}>{scope.verifiedAt}</time></p>}
      {scope?.limits && <p className="muted">
        {scope.limits.maxExtraPerSecond} extra requests/s · {scope.limits.maxDuplicatesPerAction} duplicates/action ·
        Destructive controls {scope.limits.allowDestructive ? 'allowed' : 'excluded'}
      </p>}
      <p className="muted">Imported from {report.sources.join(', ')}</p>
      <p><strong>Run status</strong> · {detection?.status ?? 'No detection report'}</p>
      {detection && <p><strong>Testing mode</strong> · {detection.workflow?.source === 'developer-supplied'
        ? detection.workflow.assertion ? 'Guided QA · declared local check' : 'Guided QA - fixed local workflow'
        : a11yOnly ? 'Accessibility check only'
        : detection.workflow?.source === 'automatic'
          ? 'Automatic discovery scan'
          : 'Not recorded in this import'}</p>}
      {detection?.workflow && <p><strong>Workflow</strong> · {detection.workflow.message}</p>}
      {detection?.workflow?.source === 'developer-supplied' && detection.workflow.assertion &&
        <p><strong>{detection.workflow.assertion.reviewed ? 'Operator-reviewed expectation' : 'Declared expectation'}</strong> · {detection.workflow.assertion.kind} · “{detection.workflow.assertion.expected}”
          {detection.workflow.assertion.also && <> and “{detection.workflow.assertion.also}”</>}
          {detection.workflow.assertion.path && <> · GET {detection.workflow.assertion.path}</>}
          {' · '}Functional checks verified · {detection.workflow.verified ? 1 : 0} of 1</p>}
      {detection?.workflow?.source === 'developer-supplied' && !detection.workflow.reliability &&
        <p>Only the expected behavior was checked. Reliability was not tested.</p>}
      {detection?.workflow?.reliability?.failureCheck && <p><strong>Failure behavior</strong> · {detection.workflow.reliability.failureCheck.status === 'violated'
        ? 'After the request failed the page showed "'+detection.workflow.reliability.failureCheck.text+'", which the check declared must not appear.'
        : 'The page did not show "'+detection.workflow.reliability.failureCheck.text+'" after the request failed.'}</p>}
      {!!detection?.workflow?.reliability?.deliveries.length && <details className="diagnostics">
        <summary>Query delivery evidence</summary>
        <p>Response delivery times in milliseconds from each replay start. Reversed runs include confirmation attempts.</p>
        <div className="table-scroll">
          <table className="delivery-evidence">
            <thead><tr><th>Order</th><th>Earlier query (ms)</th><th>Latest query (ms)</th><th>Settled result</th></tr></thead>
            <tbody>{detection.workflow.reliability.deliveries.map((row,i)=>
              <tr key={i}><td>{row.name}</td><td>{row.earlier}</td><td>{row.latest}</td><td>{row.result}</td></tr>)}</tbody>
          </table>
        </div>
      </details>}
      {detection?.workflow?.shots.some(s=>report.images?.[s]) && <details>
        <summary>Workflow screenshots</summary>
        <div className="workflow-shots">{detection.workflow.shots.map((s,i)=>report.images?.[s] && <a key={i} href={report.images[s]} target="_blank" rel="noopener noreferrer">
          <img width="240" src={report.images[s]} alt={'Workflow evidence '+(i+1)} />
          {s.endsWith('-intermediate.png') ? 'Before older response' : s.includes('-reorder-') ? 'Settled result' :
            s.includes('-baseline-') ? 'Baseline' : 'Replay'} · {i+1}</a>)}</div>
      </details>}
      {detection && (detection.workflow?.source !== 'developer-supplied' || detection.workflow.reliability) && <p><strong>Detector checks</strong> · {a11yOnly ? 'Not requested for this run' : coverageText(detection.coverage)}</p>}
      {!!detection?.outcomes?.length && <details className="diagnostics" open={detection.outcomes.some(row => row.disposition !== 'evaluated')}>
        <summary>Journey outcomes · {detection.outcomes.some(row => row.completedComparisons == null) ? 'Unknown' : detection.outcomes.reduce((n,row) => n + (row.completedComparisons ?? 0), 0)} completed comparisons</summary>
        <p>Replay counts show which interactions ran. A completed comparison tests behavior under a changed request schedule. Only reproduced defects appear under Confirmed bugs.</p>
        <ul>{detection.outcomes.map((row,i) => <li key={i} style={{overflowWrap:'anywhere'}}>
          <strong>{row.label}</strong> · {row.journeyId} · {row.completedComparisons ?? 'Unknown'} comparisons
          {!!row.trials && ' · applicable schedule trials: '+row.trials}
          {!!row.baselineChecks && ' · baseline correctness checks: '+row.baselineChecks}
          {row.baselineIssue && ' · '+row.baselineIssue.replaceAll('-', ' ')}
          {row.eligibilityIssue === 'nonrecurring-request' && ' · request missing or ambiguous across baselines'}
          {row.eligibilityIssue === 'no-request-pair' && ' · no request pair to reorder'}
          {!!row.ineligible && ' · '+row.ineligible+' ineligible perturbations'}
          {!!row.invalid && ' · '+row.invalid+' invalid trials'}
          {!!row.unappliedPerturbations && ' · '+row.unappliedPerturbations+' unapplied trials'}
          {!!row.comparisonInconclusive && ' · '+row.comparisonInconclusive+' inconclusive comparisons'}
          {!!row.unresolved && ' · '+row.unresolved+' unresolved confirmations'}
          {row.stop && ' · stopped by '+row.stop}
        </li>)}</ul>
      </details>}
      {!a11yOnly && detection && (!!detection.diagnostics.inconclusive || detection.outcomes?.some(row => row.comparisonInconclusive) || detection.workflow?.reliability?.status === 'inconclusive') &&
        <p><strong>Inconclusive comparison</strong> · At least one comparison could not establish an outcome. Check the baseline, inputs and request eligibility before retrying. Leave unsupported steps for manual review.</p>}
      {detection?.workflow?.source !== 'developer-supplied' && !a11yOnly && <p className="muted">Mode · {assistanceText[report.assistance]}</p>}
      {exploration && <p className="muted">
        Discovery · {exploration.discovery} · Explored <time dateTime={exploration.exploredAt}>{exploration.exploredAt}</time> · {exploration.actions} actions · {exploration.asyncActions} async
      </p>}
      {detection && <details className="diagnostics">
        <summary>Run diagnostics</summary>
        <dl>
          <dt>Executions</dt><dd>{detection.runs ?? 'Unavailable'}</dd>
          <dt>Detection duration</dt><dd>{detection.durationMs === undefined ? 'Unavailable' : `${detection.durationMs} ms`}</dd>
          <dt>Flaky</dt><dd>{detection.diagnostics.flaky ?? 'Unavailable'}</dd>
          <dt>Inconclusive</dt><dd>{detection.diagnostics.inconclusive ?? 'Unavailable'}</dd>
          <dt>Skipped as unsafe</dt><dd>{detection.diagnostics.unsafe ?? 'Unavailable'}</dd>
          {detection.diagnostics.reason && <><dt>Run limit</dt><dd>{detection.diagnostics.reason}</dd></>}
        </dl>
      </details>}
      <div className="report-actions-bar">
        <a className="jump-link" href="#agent-export">Jump to Export for Coding Agent (Markdown / JSON) ↓</a>
        <span className="muted">Per-finding Playwright regression export (when supported) appears inside each finding detail view.</span>
      </div>
    </div>
    {detection?.modules && <section className="panel" aria-label="Module outcomes">
      <h2>Module outcomes</h2>
      <p className="muted">Each module is evaluated on its own; a failed workflow does not block accessibility checks.</p>
      <ul>{moduleNames.map(([key, label]) => <li key={key}>
        <strong>{label}</strong> · {moduleText[detection.modules![key].status]}{detection.modules![key].reason && <span className="muted"> · {detection.modules![key].reason!.replaceAll('-', ' ')}</span>}
      </li>)}</ul>
    </section>}
    {audit && <section className="panel" aria-label="Accessibility">
      <h2>Accessibility · {audit.source} {audit.version}</h2>
      <p>{audit.scope === 'page-load' ? 'Independent page load' : 'Separate guided replay'} · main document · {audit.status}{audit.reason ? ' (' + audit.reason.replaceAll('-', ' ') + ')' : ''} · {audit.rules.length} selected rules</p>
      {audit.status === 'completed' && <p>{audit.violations.length} rules with violations · {audit.incomplete} incomplete. These results cover only the selected checks.</p>}
      {audit.passed && <p className="muted">Passed {audit.passed.length ? audit.passed.join(', ') : 'none'} · could not decide {audit.incompleteRules?.length ? audit.incompleteRules.join(', ') : 'none'} · not applicable {audit.inapplicable ?? 'unknown'}</p>}
      {audit.violations.map(v => <details key={v.id}>
        <summary>{v.id} · {v.impact ?? 'impact unknown'} · {v.count} affected</summary>
        <ul>{v.targets.map((target,i)=><li key={i}><code style={{overflowWrap:'anywhere'}}>{target}</code></li>)}</ul>
        {v.count > v.targets.length && <p>Showing the first 20 elements.</p>}
      </details>)}
    </section>}
    <section aria-labelledby="confirmed">
      <h2 id="confirmed">Confirmed bugs <span className="total">{confirmed.length}</span></h2>
      {detection && <ul className="counts" aria-label="Severity counts">
        {[...severities, 'Unscored'].map((severity, index) => <li key={severity} className={severity.toLowerCase()}>
          <span>{severity}</span><strong>{counts[index]}</strong>
        </li>)}
      </ul>}
      {confirmed.length > 0
        ? <div className="findings">{confirmed.map(item => <FindingCard key={item.id} finding={item} open={open} />)}</div>
        : <p className="empty">{a11yOnly
          ? 'No async reliability checks were requested for this run, so there are no reliability findings. See Accessibility above.'
          : detection
            ? `No confirmed findings in this import. This does not show the application is defect-free: ${coverageCaveat(detection.coverage, detection.diagnostics.inconclusive)}`
            : 'Import a detection report to see findings.'}</p>}
    </section>
    <ReviewSection label="Suspected divergences" findings={suspected} open={open} />
    <ReviewSection label="Unclassified findings" findings={unclassified} open={open} />
    <AgentExport evidence={evidence} />
    <AiInsights report={report} open={open} />
    <Advisor report={report} json={evidence.json} />
  </>;
}

const assistanceText = {
  assisted: 'Assisted: declarative semantic bindings supplied to the engine',
  unassisted: 'Unassisted: read-only black-box scan',
  unknown: 'Assistance not recorded in these artifacts',
};

function coverageText(summary: CoverageSummary) {
  if (!summary.known) return 'Coverage not recorded (older report). Evaluation completeness is unknown.';
  const parts = [`${summary.evaluated} of ${summary.journeys} journeys fully evaluated`];
  if (summary.incomplete) parts.push(`${summary.incomplete} partial`);
  if (summary.unevaluated) parts.push(`${summary.unevaluated} not evaluated`);
  if (summary.skipped) parts.push(`${summary.skipped} experiments skipped or unapplied`);
  if (summary.excludedActions) parts.push(`${summary.excludedActions} actions excluded`);
  return parts.join(' · ');
}

function coverageCaveat(summary: CoverageSummary, inconclusive: number | undefined) {
  const gaps = [];
  if (!summary.known) gaps.push('coverage was not recorded');
  else if (summary.incomplete + summary.unevaluated > 0 || summary.skipped > 0) gaps.push('coverage is partial');
  if (inconclusive) gaps.push(`${inconclusive} experiment${inconclusive === 1 ? ' was' : 's were'} inconclusive`);
  return gaps.length ? `${gaps.join(' and ')}.` : 'only the journeys and perturbations this scan covered were checked.';
}

function ReviewSection({ label, findings, open }: { label: string; findings: Finding[]; open: (finding: Finding) => void }) {
  return <details className="panel review">
    <summary>{label} <span className="total">{findings.length}</span></summary>
    {findings.length > 0
      ? <div className="findings">{findings.map(item => <FindingCard key={item.id} finding={item} open={open} />)}</div>
      : <p className="muted">No entries in this import.</p>}
  </details>;
}
