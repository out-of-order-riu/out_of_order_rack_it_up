import type { ScanSession } from './useLiveScan';

export function ScanProgress({ session, label = 'Scan' }: { session: ScanSession; label?: string }) {
  return <>
    {session.state && <div className="scan-output"><span className="output-prompt" aria-hidden="true">&gt;</span><p role="status">{label} status: {session.state}.</p></div>}
    {session.diagnostics && <details className="scan-diagnostics"><summary>Scanner diagnostics</summary><pre>{session.diagnostics}</pre></details>}
    {session.error && <p className="error" role="alert">{session.error}</p>}
  </>;
}
