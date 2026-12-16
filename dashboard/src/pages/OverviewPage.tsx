import { Showcase } from '../showcase/Showcase';
import { catalog, loadSample } from '../showcase/catalog';
import { useRef, useState } from 'react';
import { GuidedPanel } from '../features/guided/GuidedPanel';
import type { GuidedPresetId } from '../features/guided/presets';
import type { GuidedSession } from '../features/guided/useGuidedRun';
import { openReport, type Report } from '../features/report/report';
import { ScanProgress } from '../features/scan/ScanProgress';
import type { ScanPreset, ScanSession } from '../features/scan/useLiveScan';

const SCENARIO_CARDS = [
  {
    id: 'stale-search',
    title: 'Stale Search',
    sampleId: 'search',
    primary: true,
    summary: 'Overlapping search queries return out of order, leaving stale results on screen.',
    preset: 'demo-assisted' as ScanPreset,
    target: 'http://127.0.0.1:5173/shop',
    presetLabel: 'Configure /shop preset',
    statusNote: 'Interactive synthetic demo + saved V1 report + V2 calibration.',
  },
  {
    id: 'duplicate-checkout',
    title: 'Duplicate Checkout',
    sampleId: 'checkout',
    primary: false,
    summary: 'Rapid repeat clicks on Create demo order create duplicate persisted orders.',
    preset: 'demo-disposable' as ScanPreset,
    target: 'http://127.0.0.1:5173/checkout',
    presetLabel: 'Configure /checkout preset',
    statusNote: 'Saved V1 report available; no interactive showcase simulator.',
  },
  {
    id: 'stuck-spinner',
    title: 'Stuck Spinner',
    sampleId: 'spinner',
    primary: false,
    summary: 'Injecting a request timeout leaves the UI loading indicator stuck without recovery.',
    preset: null,
    target: null,
    presetLabel: null,
    statusNote: 'Saved V1 report available; no interactive showcase simulator or V2 calibration case.',
  },
] as const;

export function OverviewPage({ onReport, onScan, onGuidedRun, scanSession, guidedSession }: {
  onReport: (report: Report) => void;
  onScan: (target: string, authorized: boolean, preset: ScanPreset, disposable: boolean) => void;
  onGuidedRun: (target: string, authorized: boolean, preset: GuidedPresetId) => void;
  scanSession: ScanSession;
  guidedSession: GuidedSession;
}) {
  const [error, setError] = useState('');
  const [sampleError, setSampleError] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingSample, setLoadingSample] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [target, setTarget] = useState('http://127.0.0.1:5173');
  const [authorized, setAuthorized] = useState(false);
  const [preset, setPreset] = useState<ScanPreset>('standard');
  const [disposable, setDisposable] = useState(false);
  const ready = authorized && (preset !== 'demo-disposable' || disposable);

  async function load(files: File[]) {
    if (!files.length || busy.current) return;
    busy.current = true;
    setLoading(true);
    setError('');
    try {
      onReport(await openReport(files));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The report could not be opened.');
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }

  async function openSavedSample(sampleId: string) {
    if (busy.current) return;
    busy.current = true;
    setLoadingSample(sampleId);
    setSampleError('');
    try {
      onReport(await loadSample(sampleId));
    } catch (cause) {
      setSampleError(cause instanceof Error ? cause.message : 'Saved sample could not be loaded.');
    } finally {
      busy.current = false;
      setLoadingSample(null);
    }
  }

  return <>
    <section aria-label="Recorded scenarios">
      <div className="scenario-grid">
        {SCENARIO_CARDS.map(card => {
          const meta = catalog.samples.find(s => s.id === card.sampleId);
          return (
            <article key={card.id} className={card.primary ? 'scenario-card primary-card' : 'scenario-card'}>
              <div className="tags">
                {card.primary && <span className="badge v2-preview-badge">Primary path</span>}
                <span className="badge">SAVED / RECORDED</span>
              </div>
              <h3>{card.title}</h3>
              <p>{card.summary}</p>
              <p className="muted">
                Source: {meta?.source ?? 'demo'} · Revision: {meta?.revision ? meta.revision.slice(0, 7) : 'unknown'} · Recorded: {meta?.recordedAt?.slice(0, 10) ?? 'unknown'}
              </p>
              <p className="scenario-unavailable">{card.statusNote}</p>
              <div className="scenario-card-actions">
                <button
                  type="button"
                  className={card.primary ? 'primary' : 'secondary'}
                  disabled={loadingSample !== null}
                  onClick={() => void openSavedSample(card.sampleId)}
                >
                  {loadingSample === card.sampleId ? 'Opening…' : `Open ${card.title} report`}
                </button>
                {card.preset && card.target && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={scanSession.scanning || guidedSession.scanning}
                    onClick={() => {
                      setPreset(card.preset);
                      setTarget(card.target);
                      setAuthorized(false);
                      setDisposable(false);
                    }}
                  >
                    {card.presetLabel}
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
      {sampleError && <p className="error" role="alert">{sampleError}</p>}
    </section>
    <details className="showcase-disclosure"><summary>Explore recorded examples and interactive demo</summary><Showcase mode="local" /></details>
    <div className="section-heading"><span className="section-index">01</span><h2>Automatic testing</h2><span className="section-rule" /><span className="mode-tag">Discovery scan</span></div>
    <p className="mode-intro muted">Trying the bundled demo? Start <code>outoforder demo</code> or the Docker image. Choose the Paper &amp; Grain read-only preset and enter <code>http://127.0.0.1:5173/shop</code> to check whether results follow the latest search. Confirm permission before running because even read-only actions can change server state.</p>
    <section className="scan" aria-label="Automatic testing">
      <form onSubmit={event => { event.preventDefault(); if (!scanSession.scanning && !guidedSession.scanning && ready) onScan(target, authorized, preset, disposable); }}>
        <label htmlFor="scan-preset">Automatic preset</label>
        <select id="scan-preset" value={preset} disabled={scanSession.scanning || guidedSession.scanning} onChange={event => {
          setPreset(event.target.value as ScanPreset); setDisposable(false); setAuthorized(false);
        }}>
          <option value="standard">Standard · read-only black box</option>
          <option value="demo-assisted">Paper &amp; Grain · read-only semantic scan</option>
          <option value="demo-disposable">Paper &amp; Grain · disposable checkout</option>
        </select>
        <label htmlFor="target">Target URL</label>
        <div className="scan-controls">
          <span className="command-prefix" aria-hidden="true">$ outoforder scan</span>
          <input id="target" type="url" required value={target} onChange={event => { setTarget(event.target.value); setAuthorized(false); setDisposable(false); }} aria-describedby="scan-status" />
          <button className="primary scan-submit" type="submit" disabled={scanSession.scanning || guidedSession.scanning || !ready}>Run Scan <span aria-hidden="true">-&gt;</span></button>
        </div>
      </form>
      <label className="acknowledge"><input type="checkbox" checked={authorized} onChange={event => setAuthorized(event.target.checked)} /> I am authorized to scan this local target.</label>
      {preset === 'demo-disposable' && <label className="acknowledge">
        <input type="checkbox" checked={disposable} onChange={event => setDisposable(event.target.checked)} />
        I confirm this is a dedicated disposable demo with DEMO_RESET=1. All demo sessions may be erased.
      </label>}
      <p id="scan-status" className="muted scan-note">{preset === 'demo-disposable'
        ? 'Use /checkout on a dedicated demo. The backend is reset before each experiment.'
        : preset === 'demo-assisted'
          ? 'Target /, /shop or /orders on Paper & Grain. Only the selected page is explored. Supplied rules describe what correct results look like.'
          : 'Use Standard to explore a local HTTP fixture without demo rules. Review discovered actions and supply the visible result you expect where supported. GET requests may still have side effects. The local bridge must be running.'}</p>
      <ScanProgress session={scanSession} />
    </section>
    <div className="section-heading"><span className="section-index">02</span><h2>Guided QA</h2><span className="section-rule" /><span className="mode-tag guided">Developer-supplied</span></div>
    <p className="mode-intro muted">Start with Orders baseline to verify normal loading. Choose Orders failure recovery to check what happens when loading fails, or Accessibility only for a separate page audit. Guided QA is separate from automatic discovery and cannot confirm a defect unless the failure-recovery preset completes its evaluated comparison.</p>
    <GuidedPanel session={guidedSession} busy={scanSession.scanning || guidedSession.scanning} onRun={onGuidedRun} />
    <div className="section-heading"><span className="section-index">03</span><h2>Open a report</h2><span className="section-rule" /></div>
    <section className={`panel import ${dragging ? 'dragging' : ''}`}
      onDragOver={event => { event.preventDefault(); setDragging(true); }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={event => { event.preventDefault(); setDragging(false); void load([...event.dataTransfer.files]); }}>
      <span className="import-mark" aria-hidden="true">↳</span>
      <div className="import-copy"><h3>Load saved evidence</h3>
        <p className="muted">Choose or drop JSON files from one scan. Include referenced PNG screenshots if available.</p></div>
      <input type="file" ref={input} hidden multiple accept=".json,.png,application/json,image/png" aria-label="Report files"
        onChange={event => { void load(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ''; }} />
      <button className="secondary" disabled={loading} onClick={() => input.current?.click()}>Choose report files</button>
      {loading && <p role="status">Reading report…</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  </>;
}
