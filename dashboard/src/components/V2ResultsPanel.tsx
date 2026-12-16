import { McpSetup } from './McpSetup';
import { useEffect, useState } from 'react';
import {
  V2_ROLES,
  V2_STAGES,
  V2_STAGE_DESCRIPTIONS,
  describeDisposition,
  describeShamControl,
  describeStopCode,
  formatEvaluatedDenominator,
  type V2RoleCount,
} from './v2Model';

// Read-only view of V2 jobs, through the same tool handlers the MCP server exposes.
// Everything shown arrives sanitized from the bridge, and React escapes it again on render.

type ToolResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } };
type Job = { jobId: string; state: string; createdAt: string };
type Coverage = {
  evidence?: 'unavailable';
  jobId: string;
  state: string;
  funnel: { stages: Record<string, number>; stops: Record<string, number> };
  cases: { caseId: string; disposition: string; stoppedAt: string | null; code: string | null }[];
};
type Findings = {
  confirmed: { caseId: string; violatedAssertion: string | null }[];
  unscored: { caseId: string; disposition: string; code: string | null }[];
};
type CaseReport = {
  caseId: string;
  disposition: string;
  scored: boolean;
  violatedAssertion: string | null;
  stop: { code: string; condition: string; remedy: string; observation: string | null } | null;
  counts: Record<string, V2RoleCount>;
  attempts: {
    attemptId: string;
    role: string;
    pairIndex: number | null;
    valid: boolean;
    outcome: string | null;
    code: string | null;
    durationMs: number;
  }[];
};

async function tool<T>(name: string, input: object = {}): Promise<T> {
  const response = await fetch(`/api/v2/tools/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await response.json()) as ToolResult<T> | { error: string };
  if ('ok' in body && body.ok) return body.data;
  throw new Error('ok' in body ? body.error.message : body.error);
}

function sourceLabel(caseId: string): string {
  if (caseId.startsWith('mealie-')) return 'Mealie fixture';
  if (caseId.startsWith('control-') || caseId.startsWith('search-')) return 'Calibration fixture';
  return 'Local workspace case';
}

export function V2ResultsPanel() {
  const [jobs, setJobs] = useState<Job[]>();
  const [error, setError] = useState('');
  const [jobId, setJobId] = useState<string>();
  const [coverage, setCoverage] = useState<Coverage>();
  const [findings, setFindings] = useState<Findings>();
  const [report, setReport] = useState<CaseReport>();
  const [loadingJob, setLoadingJob] = useState(false);
  const [loadingCase, setLoadingCase] = useState(false);

  useEffect(() => {
    let disposed = false;
    tool<{ jobs: Job[] }>('run_list', { limit: 20 }).then(
      r => {
        if (!disposed) setJobs(r.jobs);
      },
      (e: unknown) => {
        if (!disposed) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      disposed = true;
    };
  }, []);

  async function openJob(id: string) {
    setJobId(id);
    setCoverage(undefined);
    setFindings(undefined);
    setReport(undefined);
    setError('');
    setLoadingJob(true);
    try {
      const [c, f] = await Promise.all([
        tool<Coverage>('coverage_get', { jobId: id }),
        tool<Findings>('findings_list', { jobId: id }),
      ]);
      setCoverage(c);
      setFindings(f);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingJob(false);
    }
  }

  async function openCase(caseId: string) {
    if (!jobId) return;
    setReport(undefined);
    setLoadingCase(true);
    setError('');
    try {
      setReport(await tool<CaseReport>('finding_get', { jobId, caseId }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingCase(false);
    }
  }

  const denominator = coverage ? formatEvaluatedDenominator(coverage.funnel.stages) : null;
  const shamInfo = report ? describeShamControl(report.counts.sham) : null;
  const reportDisp = report ? describeDisposition(report.disposition) : null;

  return (
    <div className="v2-workspace">
      <div className="panel report-meta v2-banner">
        <div className="tags">
          <span className="badge v2-preview-badge">V2 Developer Preview</span>
          <span className="badge">Local workspace storage</span>
        </div>
        <p>
          Read-only view of local V2 Playwright runs from your operator manifest. Local workspace
          runs, local calibration cases, and Mealie benchmark runs are tracked separately and never
          auto-executed from the browser.
        </p>
      </div>

      <McpSetup />

      {error && (
        <p className="empty error" role="alert">
          {error}
        </p>
      )}

      <section className="panel" aria-label="V2 runs">
        <h2>Local V2 runs</h2>
        {!jobs ? (
          !error && <p className="empty">Loading local V2 runs…</p>
        ) : jobs.length === 0 ? (
          <p className="empty">
            No local V2 runs recorded yet. Run <code>outoforder test run</code> in a terminal, or
            inspect the recorded calibration sample from Overview.
          </p>
        ) : (
          <ul className="v2-list">
            {jobs.map(j => (
              <li key={j.jobId}>
                <button
                  type="button"
                  disabled={loadingJob || loadingCase}
                  aria-pressed={j.jobId === jobId}
                  onClick={() => void openJob(j.jobId)}
                >
                  <span className="v2-job-time">{j.createdAt.replace('T', ' ').slice(0, 19)} UTC</span>
                  <span className="badge">{j.state}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {loadingJob && (
        <p className="empty" role="status">
          Loading run coverage and case outcomes…
        </p>
      )}

      {coverage?.evidence === 'unavailable' && (
        <p role="status" className="empty">Stored case evidence is unavailable. Select the run again to refresh.</p>
      )}
      {coverage && !coverage.evidence && findings && denominator && (
        <>
          <section className="panel" aria-label="Funnel">
            <h2>
              Coverage funnel <span className="total">{denominator.headline} · {denominator.missingText}</span>
            </h2>
            <p className="muted">
              Counts come directly from the recorded V2 projection across all seven pipeline stages.
            </p>
            <ol className="v2-funnel-grid">
              {V2_STAGES.map(stage => (
                <li key={stage} className="v2-stage-card">
                  <span className="v2-stage-name">{stage}</span>
                  <strong className="v2-stage-count">{coverage.funnel.stages[stage] ?? 0}</strong>
                  <span className="v2-stage-desc muted">{V2_STAGE_DESCRIPTIONS[stage]}</span>
                </li>
              ))}
            </ol>
            {Object.keys(coverage.funnel.stops).length > 0 && (
              <div className="v2-stops">
                <h3>Recorded stops before evaluation</h3>
                <ul>
                  {Object.entries(coverage.funnel.stops).map(([code, n]) => (
                    <li key={code}>
                      <code>{code}</code> × {n} — {describeStopCode(code)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="panel" aria-label="Case dispositions">
            <h2>All case dispositions ({coverage.cases.length})</h2>
            <p className="muted">
              Valid no-violation results, abstentions (inapplicable / inconclusive), timing-sensitive
              sham failures, and suspected signals are kept distinct.
            </p>
            <ul className="v2-case-list">
              {coverage.cases.map(item => {
                const info = describeDisposition(item.disposition);
                return (
                  <li key={item.caseId} className="v2-case-item">
                    <button
                      type="button"
                      disabled={loadingCase || item.disposition === 'pending' || item.disposition === 'unavailable'}
                      aria-pressed={report?.caseId === item.caseId}
                      onClick={() => void openCase(item.caseId)}
                    >
                      <div className="v2-case-header">
                        <strong>{item.caseId}</strong>
                        <span className={`badge v2-tone-${info.tone}`}>{item.disposition}</span>
                        <span className="mode-tag">{sourceLabel(item.caseId)}</span>
                        {item.stoppedAt && <span className="type">stopped at {item.stoppedAt}</span>}
                        {item.code && <code>{item.code}</code>}
                      </div>
                      <p className="muted">{item.disposition === 'pending'
                        ? 'Waiting for a verdict. Select the run again to refresh.'
                        : item.disposition === 'unavailable'
                          ? 'Evidence missing or unreadable. No result can be inferred.'
                          : info.summary}</p>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="panel" aria-label="Confirmed findings">
            <h2>Confirmed findings</h2>
            {findings.confirmed.length === 0 ? (
              <p className="empty">No confirmations in the available evidence. Pending and missing cases remain unresolved.</p>
            ) : (
              <ul className="v2-list">
                {findings.confirmed.map(f => (
                  <li key={f.caseId}>
                    <button type="button" disabled={loadingCase} onClick={() => void openCase(f.caseId)}>
                      {f.caseId} · breaks {f.violatedAssertion ?? 'recorded assertion'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel" aria-label="Not scored">
            <h2>Not scored</h2>
            <p className="empty">
              Only confirmed findings are scored. Unscored outcomes (including no-violation,
              timing-sensitive, suspected, inapplicable, and inconclusive) remain visible below.
            </p>
            {findings.unscored.length === 0 ? (
              <p className="muted">No unscored cases in this run.</p>
            ) : (
              <ul className="v2-list">
                {findings.unscored.map(f => (
                  <li key={f.caseId}>
                    <button type="button" disabled={loadingCase} onClick={() => void openCase(f.caseId)}>
                      {f.caseId} · {f.disposition}
                      {f.code ? ` · ${f.code}` : ''}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {loadingCase && (
        <p className="empty" role="status">
          Loading case details…
        </p>
      )}

      {report && shamInfo && reportDisp && (
        <section className="panel" aria-label="Case report">
          <div className="tags">
            <span className={`badge v2-tone-${reportDisp.tone}`}>{report.disposition}</span>
            <span className="mode-tag">{sourceLabel(report.caseId)}</span>
            <span className="type">{report.scored ? 'scored' : 'not scored'}</span>
          </div>
          <h2>{report.caseId}</h2>
          <p className="muted">{reportDisp.summary}</p>
          {report.violatedAssertion && (
            <p>
              <strong>Violated assertion</strong> · <code>{report.violatedAssertion}</code>
            </p>
          )}
          {report.stop && (
            <div className="v2-stop-callout">
              <p>
                <strong>Stop {report.stop.code}</strong> · {report.stop.condition}
              </p>
              <p className="muted">
                Remedy: {report.stop.remedy}
                {report.stop.observation ? ` (${report.stop.observation})` : ''}
              </p>
            </div>
          )}

          <div className={`v2-sham-box ${shamInfo.failed ? 'v2-sham-failed' : ''}`}>
            <p>
              <strong>{shamInfo.headline}</strong>
            </p>
            <p className="muted">{shamInfo.explanation}</p>
          </div>

          <div className="table-scroll">
            <table className="v2-table">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Run</th>
                  <th>Valid</th>
                  <th>Violated</th>
                </tr>
              </thead>
              <tbody>
                {V2_ROLES.filter(role => role in report.counts).map(role => {
                  const c = report.counts[role];
                  return (
                    <tr key={role}>
                      <td>{role}</td>
                      <td>{c.run}</td>
                      <td>{c.valid}</td>
                      <td>{c.violated}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <h3>Recorded attempts ({report.attempts.length})</h3>
          <ol className="v2-list">
            {report.attempts.map(a => (
              <li key={a.attemptId} className="v2-attempt-row">
                <span>
                  <strong>{a.role}</strong>
                  {a.pairIndex === null ? '' : ` #${a.pairIndex}`}
                </span>
                <span>{a.valid ? a.outcome ?? 'valid' : `invalid ${a.code ?? ''}`}</span>
                <span className="muted">{Math.round(a.durationMs / 100) / 10}s</span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
