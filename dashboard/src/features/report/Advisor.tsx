import { useEffect, useMemo, useRef, useState } from 'react';
import { advisorEvidence, contextText, priorities, projectJourneys, type Evidence } from './advisorEvidence.mjs';
import type { Report } from './report';

type Item = {
  category: string; reference: string; basis: string; check: string;
  expectation: string; prerequisite: string; uncertainty: string;
};
type Plan = {
  provider: string; model: string; latencyMs: number; usage: Record<string,number>;
  recommendations: Item[];
};

function observations(e: Evidence) {
  const c = e.coverage;
  const requested = e.modules?.reliability.status !== 'not-requested';
  const lines = [];
  if (!requested) lines.push('Reliability evaluation not requested');
  else if (!c.known) lines.push('Recorded journey coverage unknown');
  else {
    const rate = c.journeys ? 100 * c.evaluated / c.journeys : 0;
    const rounded = rate > 99.9 && rate < 100 ? '>99.9' : rate > 0 && rate < 0.1 ? '<0.1' : +rate.toFixed(1);
    const percent = c.journeys ? ' (' + rounded + '%)' : ' (percentage unavailable)';
    lines.push(c.evaluated + ' of ' + c.journeys + ' recorded journeys fully evaluated' + percent);
    lines.push(c.incomplete + ' partial · ' + c.unevaluated + ' unevaluated · ' + c.skipped + ' skipped experiments · ' + c.excludedActions + ' excluded actions');
  }
  lines.push(e.modules ? Object.entries(e.modules).map(([name,m]) =>
    (name === 'workflow' ? 'Functional workflow' : name) + ' — ' + m.status.replaceAll('-', ' ')).join(' · ') : 'Independent module status unknown');
  if (requested) {
    lines.push('Reliability findings · ' + e.counts.confirmed + ' confirmed · ' + e.counts.suspected + ' suspected · ' + e.counts.unclassified + ' unclassified');
    if (e.workflow) lines.push(e.workflow.reliability.comparisons + ' comparisons · ' + e.workflow.reliability.ineligible + ' ineligible trials');
    if (e.detail?.samples.length) {
      lines.push('Recorded categories · ' + Object.entries(e.detail.reasons).map(([k,v]) => k.replaceAll('-', ' ') + ' (' + v + ')').join(' · '));
      lines.push(e.detail.samples.length + ' journey samples · ' + e.detail.omitted + ' omitted from sample. Counts include all recorded journeys.');
    }
  }
  if (e.accessibility) {
    lines.push('Accessibility · violated rules: ' + e.accessibility.violatedRules + ' · incomplete: ' + e.accessibility.incomplete);
    for (const rule of e.accessibility.rulesWithViolations ?? [])
      lines.push([rule.id, rule.impact, rule.count == null ? null : 'affected elements: ' + rule.count].filter(Boolean).join(' · '));
  }
  return lines;
}

const labels: Record<string,string> = {
  'no-request-pair': 'Check for a comparable request pair',
  'nonrecurring-request': 'Check request recurrence',
  'expected-behavior': 'Define the expected result', 'repeatable-baseline': 'Establish a repeatable baseline',
  'verify-fix': 'Verify a candidate fix', 'extend-coverage': 'Extend functional coverage',
  'manual-only': 'Manual review only', accessibility: 'Review accessibility',
};

function reviewNote(category: string) {
  switch (category) {
    case 'no-request-pair': return 'Independently review whether two comparable requests exist in a repeatable, authorized sequence within supported scope. An expected result alone cannot establish eligibility.';
    case 'nonrecurring-request': return 'Independently compare identical authorized baselines within supported scope. Check whether the same requests recur before considering a comparison.';
    case 'accessibility': return 'Check the actual rule and affected element before deciding whether this suggestion applies.';
    case 'expected-behavior': return 'Specify a sample input and the exact visible result before evaluating.';
    case 'repeatable-baseline': return 'The reason for instability is unknown unless explicitly recorded.';
    case 'manual-only': return 'Respect all safety exclusions. This proposal does not add engine support.';
    default: return 'Confirm intended behavior independently.';
  }
}

function RequestRecovery({ evidence }: { evidence: Evidence }) {
  if (['not-requested','unsupported'].includes(evidence.modules?.reliability.status ?? '')) return null;
  const rows = evidence.detail?.samples ?? [];
  const issues = ['no-request-pair','nonrecurring-request'].flatMap(category => {
    const row = rows.find(r => r.disposition !== 'unsafe' && r.eligibilityIssue === category);
    return row ? [<li key={category}>{row.reference} · {category} · {reviewNote(category)}</li>] : [];
  });
  if (!issues.length) return null;
  return <div><strong>Local coverage recovery · deterministic fallback</strong>
    <p>No AI plan was accepted. Review the recorded request limitations manually.</p>
    <ul>{issues}</ul>
  </div>;
}

export function Advisor({ report, json }: { report: Report; json: string }) {
  const projection = useMemo(() => {
    try {
      const { detail, mapping } = projectJourneys(report.detection?.outcomes);
      const evidence = advisorEvidence({ ...JSON.parse(json), detail });
      return { evidence, mapping, lines: observations(evidence) };
    } catch { return null; }
  }, [report, json]);
  if (!projection) return <section className="panel">Adaptive QA Planner unavailable for this report.</section>;
  return <Planner report={report} {...projection} />;
}

function Planner({ report, evidence, mapping, lines }: {
  report: Report; evidence: Evidence; mapping?: Record<string,string>; lines: string[];
}) {
  const [owner, setOwner] = useState(report);
  const [draft, setDraft] = useState('');
  const [include, setInclude] = useState(false);
  const [result, setResult] = useState<{ plan: Plan; context: string }>();
  const [reviewed, setReviewed] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [report]);
  if (owner !== report) {
    setOwner(report);
    setDraft(''); setInclude(false); setResult(undefined); setReviewed([]); setLoading(false); setMessage('');
  }
  const context = include ? draft.trim() : '';
  const payload = { ...evidence, ...(context && { context, includeContext: true }) };
  let warning = '';
  try { if (include) contextText(draft); } catch (error) { warning = (error as Error).message; }

  async function analyze() {
    if (loading || warning) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true); setMessage(''); setResult(undefined); setReviewed([]);
    try {
      const response = await fetch('/api/adaption/coverage', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload), signal: controller.signal,
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok && Array.isArray(data?.recommendations)) setResult({ plan: data, context });
      else if (response.status === 503) setMessage('Adaption unavailable. No plan was generated. Use the offline example above. Check the server configuration before retrying.');
      else setMessage(typeof data?.error === 'string' ? data.error : 'Plan unavailable.');
    } catch {
      if (!controller.signal.aborted) setMessage('Plan unavailable. Check the local bridge and try again.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const plan = result?.plan;
  const metrics = plan && [plan.provider, plan.model, plan.latencyMs + ' ms',
    ...Object.entries(plan.usage ?? {}).map(([key,n]) => n + ' ' + key.replaceAll('_',' '))].join(' · ');
  const text = !plan ? '' : [
    'Adaptive QA Plan', metrics, '', 'Deterministic observations', ...lines,
    JSON.stringify(evidence, null, 2), '', 'Developer context', result?.context || 'None supplied',
    '', 'AI proposals in priority order · developer review only',
    ...plan.recommendations.flatMap((item,i) => [
      '', (i+1) + '. ' + labels[item.category] + ' · ' + (reviewed.includes(i) ? 'Reviewed' : 'Awaiting review'),
      'Evidence · ' + item.reference + ' · ' + item.basis,
      'Proposed check · ' + item.check, 'Expected · ' + item.expectation,
      'Prerequisite · ' + item.prerequisite, 'Uncertainty · ' + item.uncertainty, reviewNote(item.category),
    ]),
    '', 'Outstanding work · Confirm intended behavior and independently perform all applicable checks. Review records no execution or verdict.',
  ].join('\n');

  function download() {
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(new Blob([text], {type:'text/plain;charset=utf-8'}));
    anchor.download = 'outoforder-qa-plan.txt';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  }

  return <section className="panel planner" aria-labelledby="advisor">
    <p className="eyebrow">Sponsor integration · Adaption</p>
    <h2 id="advisor">Adaptive QA Planner</h2>
    <p>Turn a gap in the report into a manual check. Review coverage offline.
      Adaption can propose a prerequisite, an observable result and what remains uncertain.
      Suggestions never change a verdict or run a test.</p>
    <details><summary>Example check · illustrative only, no provider call</summary>
      <p>Use the synthetic shop with two overlapping searches. Type “re”, then “react”.
        After both replies, the results should still match “react”. If the requests never overlap,
        this check cannot establish how the page handles reversed replies.</p>
    </details>
    <h3>{lines[0]}</h3>
    {lines.slice(1).map(line => <p key={line}>{line}</p>)}
    {!!evidence.detail?.samples.length && <details>
      <summary>Journey references · local mapping only</summary>
      {evidence.detail.samples.map(row => <p key={row.reference}>{row.reference} · {mapping?.[row.reference]} · {row.disposition} · {row.completedComparisons ?? 'Unknown'} comparisons · {row.ineligible ?? 'Unknown'} ineligible</p>)}
    </details>}
    <h3>Local priorities</h3>
    <ol>{priorities(evidence).map(item => <li key={item.category}>
      <strong>{labels[item.category]}</strong> · {item.reference} · {item.basis}
      <p className="muted">{reviewNote(item.category)}</p>
    </li>)}</ol>
    <p>Requesting a plan sends the previewed evidence to Adaption for proposed manual checks. Compare each proposal with the local priority and verify its expectation before marking it reviewed.</p>
    <label>Optional application description and intended behavior
      <textarea rows={3} maxLength={360} value={draft} disabled={loading}
        placeholder="Describe what a user should see after an action."
        onChange={e => { setDraft(e.target.value); setInclude(false); }} />
    </label>
    <p className="muted">Use public examples only. Omit secrets, links, personal data and private content. Selected context is shared with Adaption and included in the plan.</p>
    <label><input type="checkbox" disabled={!draft.trim() || loading} checked={include} onChange={e => setInclude(e.target.checked)} /> Include context in this analysis</label>
    <details><summary>Preview evidence and context sent to Adaption</summary>
      <pre>{JSON.stringify(payload,null,2)}</pre>
    </details>
    {warning && <p role="alert">{warning}</p>}
    <button type="button" disabled={loading || !!warning} onClick={() => void analyze()}>
      {loading ? 'Analyzing coverage…' : 'Analyze Coverage'}
    </button>
    {loading && <button type="button" onClick={() => {
      request.current?.abort();
      setLoading(false);
      setMessage('Stopped waiting. A request already sent to Adaption cannot be recalled.');
    }}>Stop waiting</button>}
    {message && <p role="status">{message}</p>}
    {message && !plan && <RequestRecovery evidence={evidence} />}
    {message && !plan && evidence.coverage.known && evidence.coverage.journeys === 0 &&
      evidence.modules?.workflow.status !== 'not-requested' && evidence.modules?.reliability.status !== 'not-requested' &&
      <p><strong>Local coverage recovery · deterministic fallback</strong> — No journeys were recorded.
        Choose one authorized read-only action. Record its starting state, sample input and exact expected visible result.
        Compare manually and document any unsupported steps. No AI plan was generated.</p>}
    {plan && <div aria-live="polite">
      <h3>Proposed manual checks in priority order</h3>
      <p className="muted">{metrics}</p>
      <p>Context used · {result?.context || 'None'}</p>
      <ol>{plan.recommendations.map((item,i) => <li key={i}>
        <strong>{labels[item.category]}</strong>
        <p className="muted">Evidence · {item.reference} · {item.basis}</p>
        <p><b>Adaption proposal</b></p>
        <p>{item.check}</p>
        <p><b>Proposed expectation</b> · {item.expectation}</p>
        <p>Prerequisite · {item.prerequisite}</p>
        <p>Uncertainty · {item.uncertainty}</p>
        <p className="muted">{reviewNote(item.category)}</p>
        <label><input type="checkbox" checked={reviewed.includes(i)} onChange={e => {
          setReviewed(e.target.checked ? [...reviewed,i] : reviewed.filter(n => n !== i)); setMessage('');
        }} /> Reviewed</label>
      </li>)}</ol>
      <p>{reviewed.length} of {plan.recommendations.length} reviewed. Downloads include pending checks with their review status.</p>
      <p>Review records no execution or verdict. All applicable checks still need independent verification.</p>
      <button type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(text); setMessage('QA plan copied.'); }
        catch { setMessage('Clipboard unavailable. Download the plan instead.'); }
      }}>Copy QA Plan</button>{' '}
      <button type="button" onClick={download}>Download QA Plan</button>
    </div>}
  </section>;
}
