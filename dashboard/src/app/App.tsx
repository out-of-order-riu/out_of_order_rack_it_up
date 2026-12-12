import { useEffect, useRef, useState } from 'react';
import { type Finding, type Report } from '../features/report/report';
import { FindingDetail } from '../features/report/FindingDetail';
import { ReportView } from '../features/report/ReportView';
import { OverviewPage } from '../pages/OverviewPage';
import { Sidebar } from '../components/Sidebar';
import { ScanProgress } from '../features/scan/ScanProgress';
import { useLiveScan } from '../features/scan/useLiveScan';

export function App() {
  const [view, setView] = useState<'overview' | 'report'>('overview');
  const [report, setReport] = useState<Report>();
  const [finding, setFinding] = useState<Finding>();
  const heading = useRef<HTMLHeadingElement>(null);
  const { session: scanSession, start: startScan } = useLiveScan(showReport);

  useEffect(() => {
    heading.current?.focus();
  }, [view, finding]);

  useEffect(() => () => {
    Object.values(report?.images ?? {}).forEach(url => URL.revokeObjectURL(url));
  }, [report]);

  function navigate(next: 'overview' | 'report') {
    setFinding(undefined);
    setView(next);
  }

  function showReport(next: Report) {
    setReport(next);
    navigate('report');
  }

  const title = finding?.summary ?? (view === 'report' ? 'Scan report' : 'outoforder');
  return <div className="shell">
    <Sidebar view={view} hasReport={!!report || scanSession.scanning || !!scanSession.error} navigate={navigate} />
    <main>
      <div className={finding ? 'content detail-view' : 'content'}>
        <div className={view === 'overview' ? 'page-heading home-heading' : 'page-heading'}>
          <p className="eyebrow">{finding ? 'report / finding' : view === 'report' ? 'workspace / report' : 'workspace / scan'}</p>
          {finding && <button className="back" onClick={() => setFinding(undefined)}>← Back to scan report</button>}
          <h1 ref={heading} tabIndex={-1}>{title}</h1>
          {view === 'overview' && <p className="hero-subtitle">Find timing bugs in running websites.</p>}
        </div>
        {view === 'overview'
          ? <OverviewPage onReport={showReport} onScan={(target, authorized, preset, disposable) => void startScan(target, authorized, preset, disposable)} scanSession={scanSession} />
          : <>
              {(scanSession.scanning || scanSession.error) && <section className="panel" aria-label="Current scan"><ScanProgress session={scanSession} /></section>}
              {finding ? <FindingDetail finding={finding} images={report?.images ?? {}} /> : report ? <ReportView report={report} open={setFinding} /> : <p className="empty">The scan report will open when this scan completes.</p>}
            </>}
      </div>
    </main>
  </div>;
}

