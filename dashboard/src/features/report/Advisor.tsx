import { useEffect, useRef, useState } from 'react';
import { buildAgentEvidence } from './agentEvidence';
import { advisorEvidence } from './advisorEvidence.mjs';
import type { Report } from './report';

type Advice = {
  assessment: string;
  limitations: string[];
  recommendations: { check: string; expectation: string; reference: string }[];
  uncertainty: string;
};
type State = { report: Report; loading?: boolean; error?: string; advice?: Advice };

export function Advisor({ report }: { report: Report }) {
  const [result, setResult] = useState<State>();
  const request = useRef<AbortController | null>(null);
  const state = result?.report === report ? result : undefined;
  useEffect(() => () => request.current?.abort(), [report]);

  async function analyze() {
    const controller = new AbortController();
    request.current = controller;
    setResult({ report, loading: true });
    try {
      const evidence = JSON.parse(buildAgentEvidence(report).json);
      const response = await fetch('/api/adaption/coverage', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(advisorEvidence(evidence.testing)), signal: controller.signal,
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok && Array.isArray(data?.limitations) && Array.isArray(data?.recommendations))
        setResult({ report, advice: data });
      else setResult({ report, error: typeof data?.error === 'string' ? data.error : 'Advice unavailable.' });
    } catch {
      if (!controller.signal.aborted) setResult({ report, error: 'Advice unavailable. Check the local bridge and try again.' });
    }
  }

  const advice = state?.advice;
  return <section className="panel" aria-labelledby="advisor">
    <p className="eyebrow">Powered by Adaption</p>
    <h2 id="advisor">Adaptive QA Advisor</h2>
    <p className="muted">Send coverage, diagnostic and finding counts and evaluation status for suggested manual checks. Developer review only. No tests will run.</p>
    <button type="button" disabled={state?.loading} onClick={() => void analyze()}>
      {state?.loading ? 'Analyzing coverage…' : 'Analyze Coverage'}
    </button>
    {state?.error && <p role="alert">{state.error}</p>}
    {advice && <div aria-live="polite">
      <h3>{advice.assessment}</h3>
      <ul>{advice.limitations.map((item, i) => <li key={i}>{item}</li>)}</ul>
      <h3>Suggested checks in priority order</h3>
      <ol>{advice.recommendations.map((item, i) => <li key={i}>
        <strong>{item.check}</strong>
        <p>Proposed expectation — {item.expectation}</p>
        <p className="muted">Evidence in agent JSON · <code>{item.reference}</code></p>
      </li>)}</ol>
      <p><strong>Uncertainty</strong> · {advice.uncertainty}</p>
      <p className="muted">These suggestions cannot establish a pass or change engine findings.</p>
    </div>}
  </section>;
}
