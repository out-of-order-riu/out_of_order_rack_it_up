import { useRef, useState } from 'react';
import { openReport, type Report } from '../report/report';

export type ScanPreset = 'standard' | 'demo-assisted' | 'demo-disposable';
export type ScanSession = { state: string; diagnostics: string; error: string; scanning: boolean };
const initial: ScanSession = { state: '', diagnostics: '', error: '', scanning: false };

export function useLiveScan(onReport: (report: Report) => void) {
  const [session, setSession] = useState<ScanSession>(initial);
  const active = useRef(false);

  async function start(target: string, authorized: boolean, preset: ScanPreset = 'standard', disposable = false) {
    if (active.current) return;
    active.current = true;
    setSession({ state: 'queued', diagnostics: '', error: '', scanning: true });
    let accepted = false;
    try {
      const started = await fetch('/api/scans', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(preset === 'standard' ? { target, authorized } : { target, authorized, preset, disposable }) });
      const initialJob = await started.json();
      if (!started.ok) throw new Error(initialJob.error || 'Could not start scan.');
      accepted = true;
      const id = initialJob.id as string;
      setSession(previous => ({ ...previous, state: initialJob.state || 'queued' }));
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, 1200));
        const response = await fetch(`/api/scans/${id}`);
        if (!response.ok) throw new Error('Could not read scan status.');
        const job = await response.json();
        setSession(previous => ({ ...previous, state: job.state, diagnostics: job.diagnostics || '' }));
        if (job.state === 'failed') throw new Error(job.error || 'Scanner failed.');
        if (job.state !== 'completed') continue;
        const reportResponse = await fetch(`/api/scans/${id}/report`);
        if (!reportResponse.ok) throw new Error('Scan completed but its report is unavailable.');
        const bundle = await reportResponse.json();
        const files: File[] = bundle.files.map((entry: { name: string; value: unknown }) =>
          new File([JSON.stringify(entry.value)], entry.name, { type: 'application/json' }));
        const findings = [...(bundle.files[0].value.findings ?? []), ...(bundle.files[0].value.suspectedFindings ?? [])];
        const names = [...new Set<string>(findings.flatMap((item: { screenshots?: { baseline?: string; failing?: string } }) =>
          [item.screenshots?.baseline, item.screenshots?.failing]
            .filter((value): value is string => typeof value === 'string')
            .filter(value => value.includes(`c4-${id}/screenshots/`))
            .map(value => value.split('/').at(-1)!)))].slice(0, 40);
        const images = await Promise.all(names.map(async name => {
          try {
            const response = await fetch(`/api/scans/${id}/artifacts/${encodeURIComponent(name)}`);
            if (!response.ok) return undefined;
            return new File([await response.blob()], name, { type: 'image/png' });
          } catch { return undefined; }
        }));
        const report = await openReport([...files, ...images.filter((image): image is File => !!image)]);
        const unresolved = report.detection?.diagnostics.inconclusive ?? 0;
        const summary = report.detection?.coverage;
        const partial = summary?.known ? !summary.journeys || summary.incomplete + summary.unevaluated > 0 : true;
        const completed = unresolved > 0 || partial
          ? `Completed execution; evaluation incomplete${unresolved > 0 ? ` (${unresolved} inconclusive experiment${unresolved === 1 ? '' : 's'})` : ''}${partial ? '; coverage partial' : ''}`
          : 'Completed execution · see module results';
        onReport({ ...report, assistance: preset === 'standard' ? 'unassisted' : 'assisted', detection: report.detection && {
          ...report.detection,
          status: report.detection.status === 'Completion unknown' ? completed : report.detection.status,
        } });
        break;
      }
    } catch (cause) {
      // Never leave an optimistic queued/running label beside the error.
      setSession(previous => ({ ...previous, error: cause instanceof Error ? cause.message : 'Scan failed.',
        state: previous.state === 'queued' || previous.state === 'running' ? (accepted ? 'failed' : 'not started') : previous.state }));
    } finally {
      active.current = false;
      setSession(previous => ({ ...previous, scanning: false }));
    }
  }

  return { session, start };
}
