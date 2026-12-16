export function Sidebar({ view, hasReport, navigate }: {
  view: 'overview' | 'report' | 'v2';
  hasReport: boolean;
  navigate: (view: 'overview' | 'report' | 'v2') => void;
}) {
  return <aside className="sidebar">
    <div className="brand"><span className="brand-prompt" aria-hidden="true">&gt;_</span> outoforder<span className="brand-cursor" aria-hidden="true">_</span></div>
    <nav aria-label="Workspace">
      <button type="button" aria-current={view === 'overview' ? 'page' : undefined} onClick={() => navigate('overview')}><span aria-hidden="true">01 / </span>Overview</button>
      <button type="button" aria-current={view === 'report' ? 'page' : undefined} disabled={!hasReport} onClick={() => navigate('report')}><span aria-hidden="true">02 / </span>Scan report</button>
      <button type="button" aria-current={view === 'v2' ? 'page' : undefined} onClick={() => navigate('v2')}><span aria-hidden="true">03 / </span>V2 Playwright Preview</button>
    </nav>
    <span className="sidebar-status"><span className="status-dot" /> LOCAL WORKSPACE</span>
  </aside>;
}
