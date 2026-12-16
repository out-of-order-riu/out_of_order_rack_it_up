import React, { useEffect, useState } from 'react';
import type { Report } from '../features/report/report';
import { catalog, loadSample, results } from './catalog';
import './showcase.css';

function Illustration() {
  const [run, setRun] = useState({ patched: false, sequence: 0 });
  const [phase, setPhase] = useState(0);
  useEffect(() => {
    if (!run.sequence) return;
    const first = setTimeout(() => setPhase(2), 450);
    const last = setTimeout(() => setPhase(3), 1400);
    return () => { clearTimeout(first); clearTimeout(last); };
  }, [run]);
  function start(patched: boolean, reset = false) {
    setPhase(reset ? 0 : 1);
    setRun({ patched, sequence: reset ? 0 : run.sequence + 1 });
  }
  return <article>
    <small>Interactive illustration · no scan</small>
    <h2>Stale Search</h2>
    <p>You type “re” and then “react”. The older reply arrives last. Which results stay on screen?</p>
    <button onClick={() => start(false)}>Try buggy</button>
    <button onClick={() => start(true)}>Try patched</button>
    <button onClick={() => start(false, true)}>Reset</button>
    <p role="status">{['Choose a version.', 'Searching for “react”…', 'Latest reply · React Notebook',
      run.patched ? 'Old reply ignored · React Notebook' : 'Old reply overwrote results · Redwood Desk Tray, Reed Pen Cup, React Notebook'][phase]}</p>
    <a href="#report/search">See the recorded finding →</a>
  </article>;
}

function Recording({ id }: { id: string }) {
  const [report, setReport] = useState<Report>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let disposed = false;
    let urls: string[] = [];
    const release = () => urls.forEach(url => URL.revokeObjectURL(url));
    loadSample(id).then(value => {
      urls = Object.values(value.images ?? {});
      if (disposed) release();
      else setReport(value);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; release(); };
  }, [id, retry]);
  if (failed) return <p role="alert">Recording unavailable. <button onClick={() => { setFailed(false); setRetry(retry + 1); }}>Retry</button></p>;
  if (!report) return <p role="status">Loading recording…</p>;
  const finding = report.detection?.findings[0];
  if (!finding) return <p>No recorded evidence</p>;
  return <article>
    <small>Saved · V1 · Paper &amp; Grain · scope checked {report.scope?.verifiedAt} · revision unknown</small>
    <h2>{finding.type} · {finding.classification}</h2>
    <p>{finding.summary}</p>
    <p>{finding.rules.join(', ')}</p>
    <div className="compare">{(['baseline', 'failing'] as const).map(side => {
      const image = report.images?.[finding.screenshots?.[side] ?? ''];
      return <div key={side}><strong>{side === 'baseline' ? 'Baseline' : 'Observed'}</strong>
        {image ? <img src={image} alt={side + ' shop screen'} /> : <p>Image unavailable</p>}
        <p>{finding.diffs?.[0]?.[side]}</p></div>;
    })}</div>
  </article>;
}

function Calibration({ selected }: { selected?: string }) {
  const counts = results.funnel.stages;
  const row = results.cases.find(item => item.caseId === selected);
  return <article>
    <small>Recorded · V2 Developer Preview · local calibration · 402b285 · 16 Dec 2026 UTC</small>
    {row ? <>
      <h2>{row.caseId}</h2><p>{row.disposition} {row.code}</p>
      <p>Matched delay (sham) · {row.counts.sham.valid ? row.counts.sham.violated + ' violations in ' + row.counts.sham.valid + ' valid attempts' : 'unavailable'}</p>
      <p>If the matched delay also fails, ordering alone cannot explain the failure.</p>
      <a href="#v2/calibration">← All cases</a>
    </> : <>
      <h2>{counts.evaluated} of {counts.requested} evaluated · {counts.requested - counts.evaluated} missing</h2>
      <p>{Object.entries(counts).map(([key, value]) => key + ' ' + value).join(' · ')}</p>
      {results.cases.map(item => <p key={item.caseId}><a href={'#v2/calibration/' + item.caseId}>{item.caseId}</a> · {item.disposition}</p>)}
    </>}
  </article>;
}

export function Showcase({ mode }: { mode: 'local' | 'hosted' }) {
  const [route, setRoute] = useState(location.hash);
  useEffect(() => {
    const change = () => setRoute(location.hash);
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  const scenario = catalog.scenarios.find(s => route === '#report/' + s.v1);
  const selected = results.cases.find(c => route === '#v2/calibration/' + c.caseId);
  const overview = !route || route === '#overview';
  return <section className="ooo-show">
    <small>OutOfOrder / {mode === 'local' ? 'Local workspace' : 'Hosted showcase'}</small>
    {!overview && <p><a href="#overview">← Overview</a></p>}
    {route === '#demo/stale-search' ? <Illustration /> :
      scenario ? <Recording key={scenario.v1} id={scenario.v1} /> :
      selected || route === '#v2/calibration' ? <Calibration selected={selected?.caseId} /> :
      <>
        {!overview && <p>Example unavailable</p>}
        <h1>When the last reply wins</h1>
        <p>See how a slow response can replace the right search results in Paper &amp; Grain.</p>
        <a className="primary-demo" href="#demo/stale-search">Try Stale Search →</a>
        <h2>Recorded evidence</h2>
        {catalog.scenarios.map(s => <p key={s.id}><a href={'#report/' + s.v1}>{s.id.replaceAll('-', ' ')}</a> · V1</p>)}
        <a href="#v2/calibration">V2 calibration · Developer Preview</a>
      </>}
  </section>;
}
