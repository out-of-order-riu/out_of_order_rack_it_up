import { useState } from 'react';
import { findingGuidance, type Finding } from './report';
import { FindingBadge, reproduction } from '../../components/FindingCard';
import { RequestTimeline } from './RequestTimeline';
import { exportRegression } from './export';

const perturbationLabels: Record<string, string> = {
  kind: 'Type',
  deliveryOrder: 'Delivery order',
  deliveryIdentities: 'Delivery identities',
  requestIndex: 'Request index',
  requestIdentityKey: 'Request identity',
  mode: 'Failure mode',
  stepIndex: 'Step index',
  delayMs: 'Delay (ms)',
  probeTimeoutMs: 'Probe timeout (ms)',
  navigateToUrl: 'Destination',
  releaseAfterMs: 'Release after (ms)',
};

export function FindingDetail({ finding, images = {} }: { finding: Finding; images?: Record<string, string> }) {
  const { journey, perturbation, diffs, consoleErrors, pageErrors, screenshots, baselineRequests, failingRequests } = finding;
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const { expectation, nextStep } = findingGuidance(finding);
  const regression = exportRegression(finding);
  function download() {
    if (!('source' in regression)) return;
    const href = URL.createObjectURL(new Blob([regression.source], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = regression.filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
  return <>
    <div className="panel detail-meta">
      <div className="tags"><FindingBadge finding={finding} /><span className="type">{finding.type}</span></div>
      {expectation && <p><strong>Rule expectation</strong> · {expectation}</p>}
      <p><strong>Reported behavior</strong> · {finding.summary}</p>
      <p>{reproduction(finding)}</p>
      <p>{nextStep}</p>
      <p>Rules · {finding.rules.length ? finding.rules.join(', ') : 'Unavailable'}</p>
      {'source' in regression ? <>
        <p><strong>Supported regression export</strong> · Paper &amp; Grain demo only. Run in an authorized isolated test environment.</p>
        <button type="button" onClick={download}>Download Playwright test</button>
        <details><summary>Preview generated test</summary><pre>{regression.source}</pre></details>
        <p className="muted">Need a general non-executable evidence brief instead? Return to the report and use <strong>Export for Coding Agent</strong> (Markdown or JSON).</p>
      </> : <p><strong>Regression export</strong> · Unavailable: {regression.reason} Return to the report and use <strong>Export for Coding Agent</strong> to share reviewed evidence as Markdown or JSON. The general evidence export covers the whole report without implying an executable test.</p>}
    </div>
    <div className="detail-grid">
      <section className="panel">
        <h2>Journey</h2>
        {journey?.name && <p>{journey.name}</p>}
        {journey?.pageUrl && <p className="mono muted">{journey.pageUrl}</p>}
        {journey?.steps?.length ? <ol className="steps">{journey.steps.map((step, index) =>
          <li key={index}>
            <strong>{step.action}</strong> {step.label}
            {step.selector && <> <code>{step.selector}</code></>}
            {step.value !== undefined && <> <code>{JSON.stringify(step.value)}</code></>}
            {step.url && <> <code>{step.url}</code></>}
            {step.delayMs !== undefined && <> · {step.delayMs} ms</>}
          </li>)}</ol> : <p className="muted">Journey steps unavailable.</p>}
      </section>
      <section className="panel">
        <h2>Minimal perturbation</h2>
        {perturbation
          ? <dl>{Object.entries(perturbation).filter(([, value]) => value !== undefined).map(([key, value]) =>
              <div className="property" key={key}><dt>{perturbationLabels[key]}</dt><dd><code>{Array.isArray(value) ? value.join(' → ') : value}</code></dd></div>
            )}</dl>
          : <p className="muted">Perturbation unavailable.</p>}
      </section>
    </div>
    <section className="panel">
      <h2>Baseline vs failing</h2>
      {diffs === undefined ? <p className="muted">Diff evidence unavailable.</p> :
       !diffs.length ? <p className="muted">No differences recorded.</p> :
       diffs.map((diff, index) => <section key={index} className="diff">
         <h3>{diff.field}</h3>
         <div className="detail-grid">
           <div><h4>Baseline</h4><pre>{diff.baseline || '(empty)'}</pre></div>
           <div><h4>Failing</h4><pre>{diff.failing || '(empty)'}</pre></div>
         </div>
       </section>)}
    </section>
    <section className="panel">
      <h2>Screenshots</h2>
      <div className="detail-grid">
        {(['baseline', 'failing'] as const).map(side => <div className="screenshot" key={side}>
          <h3>{side === 'baseline' ? 'Baseline' : 'Failing'}</h3>
          {screenshots?.[side] && images[screenshots[side]!] && !broken[images[screenshots[side]!]]
            ? <a href={images[screenshots[side]!]} target="_blank" rel="noopener noreferrer" aria-label={`Open ${side} screenshot full size`}><img src={images[screenshots[side]!]} alt={`${side} screenshot evidence`} onError={() => setBroken(previous => ({ ...previous, [images[screenshots[side]!]]: true }))} /></a>
            : <p className="muted">{screenshots?.[side] ? 'Screenshot referenced in JSON. Image unavailable.' : 'Screenshot unavailable.'}</p>}
        </div>)}
      </div>
    </section>
    <section className="panel">
      <h2>Request timeline</h2>
      <RequestTimeline baseline={baselineRequests} failing={failingRequests} />
    </section>
    <section className="panel">
      <h2>Console errors</h2>
      {consoleErrors === undefined ? <p className="muted">Console evidence unavailable.</p> :
       consoleErrors.length ? <ul>{consoleErrors.map((error, index) => <li key={index}><code>{error}</code></li>)}</ul> :
       <p className="muted">No console errors recorded.</p>}
      <h3>Page errors</h3>
      {pageErrors === undefined ? <p className="muted">Page error evidence unavailable.</p> :
       pageErrors.length ? <ul>{pageErrors.map((error, index) => <li key={index}><code>{error}</code></li>)}</ul> :
       <p className="muted">No page errors recorded.</p>}
    </section>
  </>;
}

