import type { ScanSession } from './useLiveScan';

export function ScanProgress({ session }: { session: ScanSession }) {
  return <>
    {session.state && <div className="scan-output"><span className="output-prompt" aria-hidden="true">&gt;</span><p role="status">Scan status: {session.state}.</p></div>}
    {session.diagnostics && <details className="scan-diagnostics"><summary>Scanner diagnostics</summary><pre>{session.diagnostics}</pre></details>}
    {session.error && <p className="error" role="alert">{session.error}</p>}
  </>;
}
