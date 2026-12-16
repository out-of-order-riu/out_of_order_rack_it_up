import { useEffect, useRef, useState } from 'react';
import { type Finding, type Report } from '../features/report/report';
import { FindingDetail } from '../features/report/FindingDetail';
import { ReportView } from '../features/report/ReportView';
import { OverviewPage } from '../pages/OverviewPage';
import { Sidebar } from '../components/Sidebar';
import { ScanProgress } from '../features/scan/ScanProgress';
import { useLiveScan } from '../features/scan/useLiveScan';
import type { GuidedPresetId } from '../features/guided/presets';
import { ReviewChecks } from '../features/guided/ReviewChecks';
import { useGuidedRun } from '../features/guided/useGuidedRun';
import { V2Results } from '../features/v2/V2Results';

export function App() {
  const [view, setView] = useState<'overview' | 'report' | 'v2'>('overview');
  const [report, setReport] = useState<Report>();
  const [revision, setRevision] = useState(0);
  const [priorReview, setPriorReview] = useState<Report['exploration']>();
  const [finding, setFinding] = useState<Finding>();
  const heading = useRef<HTMLHeadingElement>(null);
  const { session: scanSession, start: startScan } = useLiveScan(showReport);
  const { session: guidedSession, start: startGuided } = useGuidedRun(next => {
    showReport(next);
    if (next.detection?.workflow?.source === 'developer-supplied' && next.detection.workflow.assertion?.reviewed)
      setPriorReview(report?.exploration ?? priorReview);
  });
  const anyRunActive = scanSession.scanning || guidedSession.scanning || !!scanSession.error || !!guidedSession.error;

  useEffect(() => {
    heading.current?.focus();
  }, [view, finding]);

  useEffect(() => () => {
    Object.values(report?.images ?? {}).forEach(url => URL.revokeObjectURL(url));
  }, [report]);

  function navigate(next: 'overview' | 'report' | 'v2') {
    setFinding(undefined);
    setView(next);
  }

  function showReport(next: Report) {
    setPriorReview(undefined);
    setRevision(n=>n+1);
    setReport(next);
    navigate('report');
  }

  const title = finding?.summary ?? (view === 'report' ? 'Scan report' : view === 'v2' ? 'V2 results' : 'outoforder');
  return <div className="shell">
    <Sidebar view={view} hasReport={!!report || anyRunActive} navigate={navigate} />
    <main>
      <div className={finding ? 'content detail-view' : 'content'}>
        <div className={view === 'overview' ? 'page-heading home-heading' : 'page-heading'}>
          <p className="eyebrow">{finding ? 'report / finding' : view === 'report' ? 'workspace / report' : view === 'v2' ? 'workspace / v2' : 'workspace / scan'}</p>
          {finding && <button className="back" onClick={() => setFinding(undefined)}>← Back to scan report</button>}
          <h1 ref={heading} tabIndex={-1}>{title}</h1>
          {view === 'overview' && <p className="hero-subtitle">Find timing bugs in running websites.</p>}
        </div>
        {view === 'v2' ? <V2Results /> : view === 'overview'
          ? <OverviewPage onReport={showReport}
              onScan={(target, authorized, preset, disposable) => void startScan(target, authorized, preset, disposable)}
              onGuidedRun={(target, authorized, preset: GuidedPresetId) => void startGuided(target, authorized, preset)}
              scanSession={scanSession} guidedSession={guidedSession} />
          : <>
              {(scanSession.scanning || scanSession.error) && <section className="panel" aria-label="Current scan"><ScanProgress session={scanSession} /></section>}
              {(guidedSession.scanning || guidedSession.error) && <section className="panel" aria-label="Current guided QA"><ScanProgress label="Guided QA" session={guidedSession} /></section>}
              {finding ? <FindingDetail finding={finding} images={report?.images ?? {}} /> : report ? <>
                {report.exploration && <ReviewChecks key={revision} review={report.exploration.review}
                  busy={scanSession.scanning || guidedSession.scanning} run={(target, review)=>void startGuided(target,true,'reviewed',review)}/>}
                <ReportView report={report} open={setFinding} />
                {priorReview && <details key={revision}>
                  <summary>Review another check from the previous discovery</summary>
                  <p>Recorded {priorReview.exploredAt}. These proposals are separate from the result above.</p>
                  <ReviewChecks review={priorReview.review} busy={scanSession.scanning || guidedSession.scanning}
                    run={(target, review)=>void startGuided(target,true,'reviewed',review)}/>
                </details>}
              </> : <p className="empty">{!scanSession.scanning && !scanSession.error && (guidedSession.scanning || guidedSession.error) ? 'The guided report will open when this run completes.' : 'The scan report will open when this scan completes.'}</p>}
            </>}
      </div>
    </main>
  </div>;
}

