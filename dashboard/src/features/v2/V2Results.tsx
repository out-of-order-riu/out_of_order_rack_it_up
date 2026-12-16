import { useEffect, useState } from 'react';

// Read-only view of V2 jobs, through the same tool handlers the MCP server exposes.
// Everything shown arrives sanitized from the bridge, and React escapes it again on render.

type ToolResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
type Job = { jobId: string; state: string; createdAt: string };
type Coverage = { jobId: string; state: string; evidence?: 'unavailable'; funnel: { stages: Record<string, number>; stops: Record<string, number> }; cases: { caseId: string; disposition: string; stoppedAt: string | null; code: string | null }[] };
type Findings = { confirmed: { caseId: string; violatedAssertion: string | null }[]; unscored: { caseId: string; disposition: string; code: string | null }[] };
type CaseReport = {
  caseId: string; disposition: string; scored: boolean; violatedAssertion: string | null;
  stop: { code: string; condition: string; remedy: string; observation: string | null } | null;
  counts: Record<string, { run: number; valid: number; violated: number }>;
  attempts: { attemptId: string; role: string; pairIndex: number | null; valid: boolean; outcome: string | null; code: string | null; durationMs: number }[];
};

async function tool<T>(name: string, input: object = {}): Promise<T> {
  const response = await fetch(`/api/v2/tools/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  const body = await response.json() as ToolResult<T> | { error: string };
  if ('ok' in body && body.ok) return body.data;
  throw new Error('ok' in body ? body.error.message : body.error);
}

const STAGES = ['requested', 'supported', 'reached', 'control-valid', 'intervention-verified', 'evaluated', 'confirmed'];

export function V2Results() {
  const [jobs, setJobs] = useState<Job[]>();
  const [error, setError] = useState('');
  const [jobId, setJobId] = useState<string>();
  const [coverage, setCoverage] = useState<Coverage>();
  const [findings, setFindings] = useState<Findings>();
  const [report, setReport] = useState<CaseReport>();

  useEffect(() => {
    tool<{ jobs: Job[] }>('run_list', { limit: 20 }).then(r => { setJobs(r.jobs); }, (e: unknown) => { setError(e instanceof Error ? e.message : String(e)); });
  }, []);

  async function openJob(id: string) {
    setJobId(id);
    setCoverage(undefined);
    setFindings(undefined);
    setReport(undefined);
    setError('');
    try {
      const [c, f] = await Promise.all([tool<Coverage>('coverage_get', { jobId: id }), tool<Findings>('findings_list', { jobId: id })]);
      setCoverage(c);
      setFindings(f);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  async function openCase(caseId: string) {
    if (!jobId) return;
    try { setReport(await tool<CaseReport>('finding_get', { jobId, caseId })); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  return <>
    {error && <p className="empty" role="alert">{error}</p>}
    <section className="panel" aria-label="V2 runs">
      <h2>Runs</h2>
      {!jobs ? !error && <p className="empty">Loading…</p> : jobs.length === 0 ? <p className="empty">No V2 runs yet. Run <code>outoforder test run</code> in a terminal.</p> :
        <ul className="v2-list">{jobs.map(j => <li key={j.jobId}>
          <button aria-pressed={j.jobId === jobId} onClick={() => void openJob(j.jobId)}>{j.createdAt.replace('T', ' ').slice(0, 19)} · {j.state}</button>
        </li>)}</ul>}
    </section>
    {coverage && findings && <>
      <section className="panel" aria-label="Funnel">
        <h2>Funnel</h2>
        {coverage.evidence === 'unavailable' ? <p className="empty">Stored case evidence is unavailable.</p> :
          <p>{STAGES.map(s => `${s} ${coverage.funnel.stages[s] ?? 0}`).join(' → ')}</p>}
        {Object.entries(coverage.funnel.stops).map(([code, n]) => <p key={code}>stopped: {code} × {n}</p>)}
        {coverage.cases.filter(c => c.disposition === 'unavailable' || c.disposition === 'pending').map(c =>
          <p key={c.caseId}>{c.caseId} · {c.disposition}</p>)}
      </section>
      <section className="panel" aria-label="Confirmed findings">
        <h2>Confirmed findings</h2>
        {findings.confirmed.length === 0 ? <p className="empty">No confirmed findings in this run.</p> :
          <ul className="v2-list">{findings.confirmed.map(f => <li key={f.caseId}><button onClick={() => void openCase(f.caseId)}>{f.caseId} · breaks {f.violatedAssertion}</button></li>)}</ul>}
      </section>
      <section className="panel" aria-label="Not scored">
        <h2>Not scored</h2>
        <p className="empty">Only confirmed findings are scored. These outcomes are shown so nothing is hidden.</p>
        <ul className="v2-list">{findings.unscored.map(f => <li key={f.caseId}><button onClick={() => void openCase(f.caseId)}>{f.caseId} · {f.disposition}{f.code ? ` · ${f.code}` : ''}</button></li>)}</ul>
      </section>
    </>}
    {report && <section className="panel" aria-label="Case report">
      <h2>{report.caseId}</h2>
      <p><strong>{report.disposition}</strong>{report.violatedAssertion ? ` · breaks ${report.violatedAssertion}` : ''}{report.scored ? ' · scored' : ' · not scored'}</p>
      {report.stop && <p>{report.stop.code}: {report.stop.condition} → {report.stop.remedy}{report.stop.observation ? ` (${report.stop.observation})` : ''}</p>}
      <table className="v2-table">
        <thead><tr><th>Role</th><th>Run</th><th>Valid</th><th>Violated</th></tr></thead>
        <tbody>{Object.entries(report.counts).map(([role, c]) => <tr key={role}><td>{role}</td><td>{c.run}</td><td>{c.valid}</td><td>{c.violated}</td></tr>)}</tbody>
      </table>
      <ol className="v2-list">{report.attempts.map(a => <li key={a.attemptId}>
        {a.role}{a.pairIndex === null ? '' : ` #${a.pairIndex}`} · {a.valid ? a.outcome : `invalid ${a.code ?? ''}`} · {Math.round(a.durationMs / 100) / 10}s
      </li>)}</ol>
    </section>}
  </>;
}
