import { useState } from 'react';
import { ScanProgress } from '../scan/ScanProgress';
import { guidedPreset, guidedPresets, type GuidedPresetId } from './presets';
import type { GuidedSession } from './useGuidedRun';

export function GuidedPanel({ session, busy, onRun }: {
  session: GuidedSession;
  busy: boolean;
  onRun: (target: string, authorized: boolean, preset: GuidedPresetId) => void;
}) {
  const [preset, setPreset] = useState<GuidedPresetId>('orders-baseline');
  const [target, setTarget] = useState('http://127.0.0.1:5173/orders');
  const [authorized, setAuthorized] = useState(false);
  const selected = guidedPreset(preset);

  return <section className="scan guided-qa" aria-label="Guided QA">
    <form onSubmit={event => {
      event.preventDefault();
      if (!busy && authorized) onRun(target, authorized, preset);
    }}>
      <p>Automatic scans discover interactions. Guided QA checks a specific expected result. Choose failure recovery to test reliability after the baseline passes.</p>
      <label htmlFor="guided-preset">Workflow preset</label>
      <select id="guided-preset" value={preset} disabled={busy} onChange={event => setPreset(event.target.value as GuidedPresetId)}>
        {guidedPresets.map(item => <option key={item.id} value={item.id}>{item.label} - {item.behavior}</option>)}
      </select>
      <div className="preset-summary" aria-live="polite">
        <h3>{selected.label} <span className="badge">{selected.behavior}</span></h3>
        <p>{selected.expected}</p>
        <p className="muted">{selected.id === 'accessibility'
          ? 'Any authorized 127.0.0.1 page with a port. No workflow or baseline is run.'
          : <>Expected page: <code>{selected.route}</code> on the authorized local demo. The workflow runs three baseline checks and stops at the first inconclusive replay.</>}</p>
      </div>
      <label htmlFor="guided-target">Guided workflow URL</label>
      <div className="scan-controls">
        <span className="command-prefix" aria-hidden="true">$ outoforder guided</span>
        <input id="guided-target" type="url" required value={target} disabled={busy}
          onChange={event => { setTarget(event.target.value); setAuthorized(false); }}
          aria-describedby="guided-status" />
        <button className="primary scan-submit" type="submit" disabled={busy || !authorized}>Run Guided QA <span aria-hidden="true">-&gt;</span></button>
      </div>
    </form>
    <label className="acknowledge"><input type="checkbox" checked={authorized} disabled={session.scanning} onChange={event => setAuthorized(event.target.checked)} />
      I am authorized to run guided QA against this disposable local fixture.</label>
    <p id="guided-status" className="muted scan-note">This panel uses fixed presets. Review discovered checks in a scan report. It cannot run scripts, shell commands, custom files, remote targets, or mutation flags. Standard scan restrictions still apply.</p>
    <ScanProgress label="Guided QA" session={session} />
  </section>;
}
