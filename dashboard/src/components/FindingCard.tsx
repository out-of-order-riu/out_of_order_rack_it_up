import type { Finding } from '../features/report/report';

export function reproduction(finding: Finding) {
  const result = finding.reproductions;
  return result ? `${result.passed}/${result.total} reproduced` : 'Reproduction counts unavailable';
}

export function FindingCard({ finding, open }: { finding: Finding; open: (finding: Finding) => void }) {
  return <article className="finding">
    <div className="tags">
      <FindingBadge finding={finding} />
      <span className="type">{finding.type}</span>
    </div>
    <h3><button className="link-button" onClick={() => open(finding)}>{finding.summary}</button></h3>
    <p className="muted">{finding.journey?.name ?? 'Journey unavailable'}</p>
    {finding.journey?.pageUrl && <p className="muted mono">{finding.journey.pageUrl}</p>}
    <footer>
      {finding.rules.length > 0 && <span>Rules · {finding.rules.join(', ')}</span>}
      <span>{reproduction(finding)}</span>
    </footer>
  </article>;
}

export function FindingBadge({ finding }: { finding: Finding }) {
  const label = finding.classification === 'confirmed' ? finding.severity ?? 'Unscored' : 'Needs review';
  return <span className={`badge ${finding.severity?.toLowerCase() ?? ''}`}>{label}</span>;
}

