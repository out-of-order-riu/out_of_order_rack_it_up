import { useRef, useState } from 'react';
import { openReport, type Report } from '../report/report';
import type { Review } from './ReviewChecks';
import type { GuidedPresetId } from './presets';

export type GuidedSession = { state: string; diagnostics: string; error: string; scanning: boolean };
const initial: GuidedSession = { state: '', diagnostics: '', error: '', scanning: false };

function screenshotReferences(value: unknown) {
  const found = new Set<string>();
  const visit = (entry: unknown, depth: number) => {
    if (depth > 12) return;
    if (typeof entry === 'string') {
      if (/^runs\/[^/]+\/screenshots\/[^/]+\.png$/i.test(entry)) found.add(entry);
      return;
    }
    if (!entry || typeof entry !== 'object') return;
    for (const child of Array.isArray(entry) ? entry : Object.values(entry)) visit(child, depth + 1);
  };
  visit(value, 0);
  return [...found];
}

export function useGuidedRun(onReport: (report: Report) => void) {
  const [session, setSession] = useState<GuidedSession>(initial);
  const active = useRef(false);

  async function start(target: string, authorized: boolean, preset: GuidedPresetId | 'reviewed', review?:Review) {
    if (active.current) return;
    active.current = true;
    setSession({ state: 'queued', diagnostics: '', error: '', scanning: true });
    let accepted = false;
    try {
      const started = await fetch('/api/guided-runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target, authorized, preset, review }),
      });
      const initialJob = await started.json();
      if (!started.ok) throw new Error(initialJob.error || 'Could not start guided QA.');
      accepted = true;
      const id = initialJob.id as string;
      setSession(previous => ({ ...previous, state: initialJob.state || 'queued' }));
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, 1200));
        const response = await fetch(`/api/guided-runs/${id}`);
        if (!response.ok) throw new Error('Could not read guided QA status.');
        const job = await response.json();
        setSession(previous => ({ ...previous, state: job.state, diagnostics: job.diagnostics || '' }));
        if (job.state === 'failed') throw new Error(job.error || 'Guided QA failed.');
        if (job.state !== 'completed') continue;
        const reportResponse = await fetch(`/api/guided-runs/${id}/report`);
        if (!reportResponse.ok) throw new Error('Guided QA completed but its report is unavailable.');
        const bundle = await reportResponse.json();
        const files: File[] = bundle.files.map((entry: { name: string; value: unknown }) =>
          new File([JSON.stringify(entry.value)], entry.name, { type: 'application/json' }));
        const detection = bundle.files[0]?.value;
        const names = [...new Set(screenshotReferences(detection).map(reference => reference.split('/').at(-1)!))].slice(0, 40);
        const images = await Promise.all(names.map(async name => {
          try {
            const response = await fetch(`/api/guided-runs/${id}/artifacts/${encodeURIComponent(name)}`);
            if (!response.ok) return undefined;
            return new File([await response.blob()], name, { type: 'image/png' });
          } catch { return undefined; }
        }));
        onReport(await openReport([...files, ...images.filter((image): image is File => !!image)]));
        break;
      }
    } catch (cause) {
      // Never leave an optimistic queued/running label beside the error.
      setSession(previous => ({ ...previous, error: cause instanceof Error ? cause.message : 'Guided QA failed.',
        state: previous.state === 'queued' || previous.state === 'running' ? (accepted ? 'failed' : 'not started') : previous.state }));
    } finally {
      active.current = false;
      setSession(previous => ({ ...previous, scanning: false }));
    }
  }

  return { session, start };
}
