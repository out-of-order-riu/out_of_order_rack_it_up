import React, { useEffect, useMemo, useState } from 'react';
import {
  V2_ROLES,
  V2_STAGES,
  V2_STAGE_DESCRIPTIONS,
  describeDisposition,
  describeShamControl,
  describeStopCode,
  formatEvaluatedDenominator,
  validateV2Results,
  type V2ProjectedResults,
} from '../components/v2Model';
import type { Report } from '../features/report/report';
import { catalog, loadSample, results } from './catalog';
import './showcase.css';

const SCENARIO_COPY: Record<
  string,
  {
    title: string;
    summary: string;
    primary?: boolean;
    unavailableNote?: string;
  }
> = {
  'stale-search': {
    title: 'Stale Search',
    primary: true,
    summary:
      'Typing “re” then “react” fires overlapping search requests; if “re” arrives last, buggy UI overwrites the newer “react” results.',
  },
  'duplicate-checkout': {
    title: 'Duplicate Checkout',
    summary:
      'Repeating a click on Create demo order submits duplicate order POST requests and creates duplicated persisted orders.',
    unavailableNote:
      'Interactive illustration unavailable (no live backend simulator in static showcase). View the saved V1 finding below.',
  },
  'stuck-spinner': {
    title: 'Stuck Spinner',
    summary:
      'Injecting a timeout failure on search leaves the loading indicator active instead of recovering cleanly.',
    unavailableNote:
      'Interactive illustration unavailable (no patched interactive simulator in showcase). View the saved V1 finding below.',
  },
};

function formatRecordedMeta(sampleId: string | null) {
  const entry = catalog.samples.find(item => item.id === sampleId);
  if (!entry) return 'No recorded sample mapped';
  const revision = entry.revision ? entry.revision.slice(0, 7) : 'unknown';
  const date = entry.recordedAt ?? 'date unknown';
  return entry.kind === 'v1'
    ? `SAVED / RECORDED · V1 · demo · scope checked ${entry.scopeCheckedAt.slice(0, 10)} · run revision unknown`
    : `SAVED / RECORDED · V2 · ${entry.source} · revision ${revision} · summary ${date}`;
}

function Illustration() {
  const [run, setRun] = useState({ patched: false, sequence: 0 });
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    if (!run.sequence) return;
    const first = setTimeout(() => setPhase(2), 450);
    const last = setTimeout(() => setPhase(3), 1400);
    return () => {
      clearTimeout(first);
      clearTimeout(last);
    };
  }, [run]);

  function start(patched: boolean, reset = false) {
    setPhase(reset ? 0 : 1);
    setRun({ patched, sequence: reset ? 0 : run.sequence + 1 });
  }

  const statusText = [
    'Choose a version.',
    'Searching for “react”…',
    'Latest reply · React Notebook',
    run.patched
      ? 'Old reply ignored · React Notebook'
      : 'Old reply overwrote results · Redwood Desk Tray, Reed Pen Cup, React Notebook',
  ][phase];

  return (
    <article className="show-panel">
      <div className="show-badges">
        <span className="show-badge show-badge-accent">Interactive illustration · no scan</span>
        <span className="show-badge">Synthetic simulation · Paper &amp; Grain</span>
      </div>
      <h2>Stale Search</h2>
      <p>
        You type “re” and then “react”. The older reply arrives last. Which results stay on screen?
      </p>
      <div className="show-actions">
        <button type="button" onClick={() => start(false)}>
          Try buggy
        </button>
        <button type="button" className="show-btn-secondary" onClick={() => start(true)}>
          Try patched
        </button>
        <button type="button" className="show-btn-ghost" onClick={() => start(false, true)}>
          Reset
        </button>
      </div>
      <div className="show-sim-box" aria-live="polite">
        <div className="show-sim-row">
          <span className="show-sim-label">Simulated query sequence:</span>
          <code>q=&quot;re&quot; (slow) → q=&quot;react&quot; (fast)</code>
        </div>
        <p role="status" className="show-status-text">
          {statusText}
        </p>
        <p className="show-muted">
          Describes only visible synthetic browser state above; no live scanner or engine timing is
          executed.
        </p>
      </div>
      <div className="show-footer-links">
        <a href="#report/search">See the recorded finding →</a>
      </div>
    </article>
  );
}

function Recording({ id, mode }: { id: string; mode: 'local' | 'hosted' }) {
  const [report, setReport] = useState<Report>();
  const [failed, setFailed] = useState('');
  const [retry, setRetry] = useState(0);
  const sampleMeta = catalog.samples.find(item => item.id === id);

  useEffect(() => {
    let disposed = false;
    let urls: string[] = [];
    const release = () => urls.forEach(url => URL.revokeObjectURL(url));
    setReport(undefined);
    setFailed('');
    loadSample(id)
      .then(value => {
        urls = Object.values(value.images ?? {});
        if (disposed) release();
        else setReport(value);
      })
      .catch(cause => {
        if (!disposed) {
          setFailed(cause instanceof Error ? cause.message : 'Recording unavailable.');
        }
      });
    return () => {
      disposed = true;
      release();
    };
  }, [id, retry]);

  if (failed) {
    return (
      <article className="show-panel" role="alert">
        <h2>Recording unavailable</h2>
        <p>{failed}</p>
        <div className="show-actions">
          <button
            type="button"
            onClick={() => {
              setFailed('');
              setRetry(retry + 1);
            }}
          >
            Retry
          </button>
        </div>
      </article>
    );
  }
  if (!report) {
    return (
      <p role="status" className="show-panel">
        Loading saved recording…
      </p>
    );
  }
  const finding = report.detection?.findings[0];
  if (!finding) {
    return (
      <article className="show-panel">
        <h2>No recorded evidence</h2>
        <p className="show-muted">
          The saved sample loaded cleanly, but contains no recorded finding entries.
        </p>
      </article>
    );
  }

  return (
    <article className="show-panel">
      <div className="show-badges">
        <span className="show-badge show-badge-accent">SAVED / RECORDED · V1</span>
        <span className="show-badge">Source: {sampleMeta?.source ?? 'demo'}</span>
        <span className="show-badge">
          Revision: {sampleMeta?.revision ? sampleMeta.revision.slice(0, 7) : 'unknown'}
        </span>
      </div>
      <p className="show-meta-line">
        Paper &amp; Grain · Scope verified:{' '}
        <time dateTime={report.scope?.verifiedAt}>{report.scope?.verifiedAt ?? 'unknown'}</time> ·
        Target: <code>{report.target ?? 'unknown'}</code>
      </p>
      <div className="show-switcher" role="group" aria-label="Switch saved V1 report">
        {catalog.scenarios
          .filter(s => s.v1)
          .map(s => (
            <button
              key={s.id}
              type="button"
              className={s.v1 === id ? 'show-tab-btn active' : 'show-tab-btn'}
              aria-pressed={s.v1 === id}
              onClick={() => {
                location.hash = `#report/${s.v1}`;
              }}
            >
              {SCENARIO_COPY[s.id]?.title ?? s.id}
            </button>
          ))}
      </div>
      <h2>
        {finding.type} · {finding.classification}
      </h2>
      <p>{finding.summary}</p>
      <p className="show-meta-line">
        Violated rules: <code>{finding.rules.join(', ') || 'none recorded'}</code>
        {finding.reproductions &&
          ` · Reproductions: ${finding.reproductions.passed}/${finding.reproductions.total}`}
      </p>
      <div className="compare">
        {(['baseline', 'failing'] as const).map(side => {
          const image = report.images?.[finding.screenshots?.[side] ?? ''];
          return (
            <div key={side} className="show-shot-card">
              <strong>{side === 'baseline' ? 'Baseline' : 'Observed'}</strong>
              {image ? (
                <img src={image} alt={`${side} shop screen`} />
              ) : (
                <p className="show-muted">Image unavailable</p>
              )}
              <p className="show-diff-text">{finding.diffs?.[0]?.[side] ?? 'No visible text diff recorded.'}</p>
            </div>
          );
        })}
      </div>
      <p className="show-muted show-note">
        {mode === 'hosted'
          ? 'Read-only saved evidence. Live rescanning, file import, and executable Playwright test export require the local workspace.'
          : 'Saved showcase sample. Open this sample from the Local Overview cards or import scan artifacts below to inspect full timelines and exports.'}
      </p>
    </article>
  );
}

function Calibration({ selected }: { selected?: string }) {
  const sampleMeta = catalog.samples.find(item => item.id === 'calibration');
  const parsed = useMemo<{ data?: V2ProjectedResults; error?: string }>(() => {
    try {
      return { data: validateV2Results(results) };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : 'Calibration fixture unavailable.' };
    }
  }, []);

  if (parsed.error || !parsed.data) {
    return (
      <article className="show-panel" role="alert">
        <h2>V2 calibration data unavailable</h2>
        <p>{parsed.error ?? 'Missing calibration projection.'}</p>
      </article>
    );
  }

  const data = parsed.data;
  const counts = data.funnel.stages;
  const denominator = formatEvaluatedDenominator(counts);
  const row = data.cases.find(item => item.caseId === selected);

  return (
    <article className="show-panel">
      <div className="show-badges">
        <span className="show-badge show-badge-accent">SAVED / RECORDED · V2 Developer Preview</span>
        <span className="show-badge">Source: local calibration (6 cases · Mealie excluded)</span>
        <span className="show-badge">
          Revision: {sampleMeta?.revision ? sampleMeta.revision.slice(0, 7) : 'unknown'}
        </span>
      </div>
      <p className="show-meta-line">
        Recorded:{' '}
        <time dateTime={sampleMeta?.recordedAt ?? undefined}>
          {sampleMeta?.recordedAt ?? 'unknown'}
        </time>{' '}
        · State: <code>{data.state}</code> · Distinct from live local workspace runs and Mealie
        benchmark runs.
      </p>

      {row ? (
        (() => {
          const disp = describeDisposition(row.disposition);
          const sham = describeShamControl(row.counts?.sham);
          const stopDesc = describeStopCode(row.code);
          return (
            <>
              <div className="show-badges">
                <span className={`show-badge show-tone-${disp.tone}`}>{row.disposition}</span>
                {row.stoppedAt && <span className="show-badge">Stopped at: {row.stoppedAt}</span>}
                {row.code && <code>{row.code}</code>}
              </div>
              <h2>{row.caseId}</h2>
              <p>{disp.summary}</p>
              {stopDesc && (
                <p className="show-callout">
                  <strong>Stop reason ({row.code}):</strong> {stopDesc}
                </p>
              )}
              <div className={`show-callout ${sham.failed ? 'show-callout-amber' : ''}`}>
                <p>
                  <strong>{sham.headline}</strong>
                </p>
                <p className="show-muted">{sham.explanation}</p>
              </div>
              {row.counts && (
                <div className="show-table-scroll">
                  <table className="show-table">
                    <thead>
                      <tr>
                        <th>Role</th>
                        <th>Run</th>
                        <th>Valid</th>
                        <th>Violated</th>
                      </tr>
                    </thead>
                    <tbody>
                      {V2_ROLES.map(role => {
                        const c = row.counts![role];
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
              )}
              <div className="show-footer-links">
                <a href="#v2/calibration">← All cases</a>
              </div>
            </>
          );
        })()
      ) : (
        <>
          <h2>
            {denominator.headline} · {denominator.missingText}
          </h2>
          <p className="show-muted">
            Seven projected pipeline stages from the reviewed local calibration sample (no invented
            counts):
          </p>
          <ol className="show-funnel">
            {V2_STAGES.map(stage => (
              <li key={stage} className="show-funnel-stage">
                <span className="show-stage-label">{stage}</span>
                <strong>{counts[stage] ?? 0}</strong>
                <span className="show-stage-desc">{V2_STAGE_DESCRIPTIONS[stage]}</span>
              </li>
            ))}
          </ol>
          {Object.keys(data.funnel.stops).length > 0 && (
            <div className="show-callout">
              <strong>Recorded stops before evaluation:</strong>
              <ul className="show-list">
                {Object.entries(data.funnel.stops).map(([code, n]) => (
                  <li key={code}>
                    <code>{code}</code> × {n} — {describeStopCode(code)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <h3>Calibration cases ({data.cases.length})</h3>
          <p className="show-muted">
            Valid no-violation outcomes, abstentions (inapplicable / inconclusive), timing-sensitive
            matched-delay failures, and suspected signals are reported separately.
          </p>
          <ul className="show-case-list">
            {data.cases.map(item => {
              const disp = describeDisposition(item.disposition);
              return (
                <li key={item.caseId} className="show-case-item">
                  <div className="show-case-top">
                    <a href={`#v2/calibration/${item.caseId}`}>{item.caseId}</a>
                    <span className={`show-badge show-tone-${disp.tone}`}>{item.disposition}</span>
                    {item.stoppedAt && (
                      <span className="show-muted">stopped at {item.stoppedAt}</span>
                    )}
                    {item.code && <code>{item.code}</code>}
                  </div>
                  <p className="show-muted">{disp.summary}</p>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </article>
  );
}

export function Showcase({ mode }: { mode: 'local' | 'hosted' }) {
  const [route, setRoute] = useState(() => location.hash);

  useEffect(() => {
    const change = () => setRoute(location.hash);
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);

  const scenario = catalog.scenarios.find(s => s.v1 && route === `#report/${s.v1}`);
  const selected = results.cases.find(c => route === `#v2/calibration/${c.caseId}`);
  const isDemo = route === '#demo/stale-search';
  const isV2 = Boolean(selected) || route === '#v2/calibration';
  const isReport = Boolean(scenario);
  const overview = !route || route === '#overview';
  const unknownRoute = !overview && !isDemo && !isReport && !isV2;

  const activeSection = isReport ? 'report' : isV2 ? 'v2' : 'showcase';

  return (
    <section className="ooo-show" aria-label="OutOfOrder Showcase">
      <header className="show-header">
        <div className="show-brand-row">
          <span className="show-brand">&gt;_ OutOfOrder</span>
          <span className="show-mode-pill">
            {mode === 'local' ? 'LOCAL WORKSPACE' : 'HOSTED SHOWCASE'}
          </span>
        </div>
        <nav className="show-nav" aria-label="Showcase sections">
          <button
            type="button"
            className="show-nav-btn"
            aria-current={activeSection === 'showcase' ? 'page' : undefined}
            onClick={() => {
              location.hash = '#overview';
            }}
          >
            01 / Interactive showcase
          </button>
          <button
            type="button"
            className="show-nav-btn"
            aria-current={activeSection === 'report' ? 'page' : undefined}
            onClick={() => {
              location.hash = '#report/search';
            }}
          >
            02 / Scan report viewer
          </button>
          <button
            type="button"
            className="show-nav-btn"
            aria-current={activeSection === 'v2' ? 'page' : undefined}
            onClick={() => {
              location.hash = '#v2/calibration';
            }}
          >
            03 / V2 Playwright Preview
          </button>
        </nav>
      </header>

      {!overview && !unknownRoute && (
        <p className="show-back-row">
          <a href="#overview">← Overview</a>
        </p>
      )}

      {isDemo ? (
        <Illustration />
      ) : scenario && scenario.v1 ? (
        <Recording key={scenario.v1} id={scenario.v1} mode={mode} />
      ) : isV2 ? (
        <Calibration selected={selected?.caseId} />
      ) : (
        <>
          {unknownRoute && (
            <p className="show-callout show-callout-amber" role="status">
              Route <code>{route}</code> is unavailable in this showcase. Showing overview instead.
            </p>
          )}
          <h1>Catch timing bugs before users do.</h1>
          <p className="show-lead">
            A shopper types “react”. A slower reply for “re” replaces the right results.
            OutOfOrder checks whether changing response order breaks a rule your app should keep.
          </p>
          <div className="show-actions">
            <a className="primary-demo" href="#demo/stale-search">Try Stale Search →</a>
            <span className="show-muted">Interactive illustration · no install or account</span>
          </div>
          <p className="show-muted">Compare buggy and patched behavior, then open a recorded report.
            Real QA runs stay in the local workspace.</p>

          <div className="show-scenarios">
            {catalog.scenarios.map(item => {
              const copy = SCENARIO_COPY[item.id];
              return (
                <article
                  key={item.id}
                  className={copy?.primary ? 'show-card show-card-primary' : 'show-card'}
                >
                  <div className="show-badges">
                    {copy?.primary && (
                      <span className="show-badge show-badge-accent">Primary path</span>
                    )}
                    <span className="show-badge">
                      {item.interactive ? 'Interactive + Saved V1' : 'Saved V1 only'}
                    </span>
                  </div>
                  <h3>{copy?.title ?? item.id}</h3>
                  <p>{copy?.summary}</p>
                  <p className="show-card-meta">{formatRecordedMeta(item.v1)}</p>
                  <div className="show-card-actions">
                    {!item.interactive && (
                      <p className="show-muted">{copy?.unavailableNote}</p>
                    )}
                    {item.v1 ? (
                      <a href={`#report/${item.v1}`}>
                        Open saved {item.id.replaceAll('-', ' ')} report
                      </a>
                    ) : (
                      <span className="show-muted">No V1 recording mapped</span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          <section className="show-panel">
            <div className="show-badges">
              <span className="show-badge show-badge-accent">Developer Preview</span>
              <span className="show-badge">Local calibration · 6 cases</span>
            </div>
            <h2>V2 Playwright Preview</h2>
            <p className="show-muted">
              Inspect projected 7-stage funnel counts, matched-delay (sham) controls, and all 6
              local calibration dispositions (Mealie benchmark cases excluded from this static
              sample).
            </p>
            <p className="show-card-meta">{formatRecordedMeta('calibration')}</p>
            <div className="show-footer-links">
              <a href="#v2/calibration">V2 calibration · Developer Preview →</a>
            </div>
          </section>
          <section className="show-panel">
            <h2>What the checks found</h2>
            <p>RaceBench · 19 labelled bugs · 16 Dec 2026 · 402b285</p>
            <p>With application rules, 14–19 of 19 bugs were confirmed across six configurations.
              Without them, each confirmed 4 of 19. Two assisted configurations also reported one extra finding each.</p>
            <p className="show-muted">Synthetic calibration only. In V1 Explorer, inspect individual findings and export evidence locally.
              V2 checks declared request pairs. The optional Adaption planner suggests manual follow-up checks after consent.</p>
            <div className="show-footer-links">
              <a href="https://github.com/out-of-order-riu/out_of_order_rack_it_up" rel="noreferrer">Source and local setup ↗</a>
              <span>out-of-order-riu · MIT</span>
            </div>
          </section>
        </>
      )}
    </section>
  );
}
