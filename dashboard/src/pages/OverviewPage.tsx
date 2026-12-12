import { useRef, useState } from 'react';
import { openReport, type Report } from '../features/report/report';
import { ScanProgress } from '../features/scan/ScanProgress';
import type { ScanPreset, ScanSession } from '../features/scan/useLiveScan';

export function OverviewPage({ onReport, onScan, scanSession }: {
  onReport: (report: Report) => void;
  onScan: (target: string, authorized: boolean, preset: ScanPreset, disposable: boolean) => void;
  scanSession: ScanSession;
}) {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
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

  return <>
    <div className="section-heading"><span className="section-index">01</span><h2>New scan</h2><span className="section-rule" /></div>
    <section className="scan" aria-label="New scan">
      <form onSubmit={event => { event.preventDefault(); if (!scanSession.scanning && ready) onScan(target, authorized, preset, disposable); }}>
        <label htmlFor="scan-preset">Scan mode</label>
        <select id="scan-preset" value={preset} disabled={scanSession.scanning} onChange={event => {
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
          <button className="primary scan-submit" type="submit" disabled={scanSession.scanning || !ready}>Run Scan <span aria-hidden="true">↗</span></button>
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
          ? 'Target /, /shop or /orders on Paper & Grain. Only the selected page is explored.'
          : 'Read-only HTTP scan. GET requests may still have side effects. The local bridge must be running.'}</p>
      <ScanProgress session={scanSession} />
    </section>
    <div className="section-heading"><span className="section-index">02</span><h2>Open a report</h2><span className="section-rule" /></div>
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
