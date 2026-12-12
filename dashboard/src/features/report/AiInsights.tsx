import { useState } from 'react';
import type { Finding, Report } from './report';

type Group = { title: string; findingIds: string[]; explanation: string; verdict: 'likely-real' | 'likely-noise' | 'unclear'; verdictReason: string };

const verdictLabel = { 'likely-real': 'Likely real', 'likely-noise': 'Likely noise', unclear: 'Unclear' };

const compact = (item: Finding) => ({
  id: item.id, type: item.type, summary: item.summary, classification: item.classification, rules: item.rules,
  page: item.journey?.pageUrl, journey: item.journey?.name,
  perturbation: item.perturbation && JSON.stringify(item.perturbation),
  reproduced: item.reproductions && `${item.reproductions.passed}/${item.reproductions.total}`,
  diffs: item.diffs?.map(diff => `${diff.field}: baseline "${diff.baseline}" vs failing "${diff.failing}"`),
  errors: [...(item.consoleErrors ?? []), ...(item.pageErrors ?? [])],
});

export function AiInsights({ report, open }: { report: Report; open: (finding: Finding) => void }) {
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'error' | 'done'; groups?: Group[]; error?: string; tokens?: number; full?: number }>({ status: 'idle' });
  const findings = [...report.confirmed, ...report.suspected, ...report.unclassified];
  if (!findings.length) return null;
  const byId = new Map(findings.map(item => [item.id, item]));

  async function analyze() {
    setState({ status: 'loading' });
    try {
      const response = await fetch('/api/ai/analyze', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ findings: findings.slice(0, 40).map(compact) }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'AI analysis failed.');
      // shortcut: ~4 characters per token is a rough estimate, not a tokenizer count.
      const full = Math.ceil(JSON.stringify(findings).length / 4);
      setState({ status: 'done', groups: body.groups, tokens: body.tokens, full });
    } catch (error) {
      setState({ status: 'error', error: error instanceof Error ? error.message : 'AI analysis failed.' });
    }
  }

  return <section className="panel" aria-labelledby="ai-insights">
    <h2 id="ai-insights">AI insights</h2>
    <p className="muted">Groups duplicates, triages likely noise and explains each bug in plain English. Finding details are sent to Groq. Suggestions only: verify before acting.</p>
    <button type="button" onClick={() => void analyze()} disabled={state.status === 'loading'}>
      {state.status === 'loading' ? 'Analyzing…' : state.status === 'done' ? 'Re-analyze with AI' : 'Analyze with AI'}
    </button>
    {state.status === 'error' && <p role="alert">{state.error}</p>}
    {state.status === 'done' && state.tokens !== undefined && <p className="muted">
      Used {state.tokens.toLocaleString()} tokens. The scanner already ran the browser, replays and minimization, so the AI only reads a compact evidence summary.
      Pasting these findings' full details into a chat would be ≈{state.full?.toLocaleString()} tokens (estimate), before any source code or logs.
    </p>}
    {state.groups?.map(group => <article className="finding" key={group.findingIds.join('|')}>
      <div className="tags">
        <span className="badge">{verdictLabel[group.verdict]}</span>
        <span className="type">{group.findingIds.length} finding{group.findingIds.length === 1 ? '' : 's'}</span>
      </div>
      <h3>{group.title}</h3>
      {group.explanation && <p>{group.explanation}</p>}
      {group.verdictReason && <p className="muted">{group.verdictReason}</p>}
      <ul>{group.findingIds.map(id => byId.get(id)).filter((item): item is Finding => !!item).map(item =>
        <li key={item.id}><button className="link-button" onClick={() => open(item)}>{item.summary}</button>
          {item.journey?.pageUrl && <span className="muted mono"> · {item.journey.pageUrl}</span>}</li>)}</ul>
    </article>)}
  </section>;
}
