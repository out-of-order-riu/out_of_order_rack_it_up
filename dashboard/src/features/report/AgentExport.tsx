import { useMemo, useState } from 'react';
import type { Report } from './report';
import { buildAgentEvidence } from './agentEvidence';

const number = (value: number) => value.toLocaleString('en-US');

function reduction(value: number) {
  return value >= 0 ? `${value}% fewer estimated input tokens` : `${Math.abs(value)}% larger than the original (small report; savings appear on large reports)`;
}

export function AgentExport({ report }: { report: Report }) {
  const evidence = useMemo(() => buildAgentEvidence(report), [report]);
  const [message, setMessage] = useState('');
  const { stats } = evidence;

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(`${label} copied.`);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      let copied = false;
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      area.remove();
      setMessage(copied ? `${label} copied.` : `Could not copy ${label}. Use Download instead.`);
    }
  }

  function download(text: string, filename: string, type: string) {
    const href = URL.createObjectURL(new Blob([text], { type }));
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
    setMessage(`${filename} downloaded.`);
  }

  return <section className="panel agent-export" aria-labelledby="agent-export">
    <h2 id="agent-export">Export for Coding Agent</h2>
    <p className="muted">Creates a compact Markdown or JSON brief locally from this report. It preserves engine classifications, reproduction counts, observed behavior and coverage limitations. No API key, LLM or external request is used.</p>
    <dl className="agent-metrics">
      <div className="agent-metric"><dt>Original imported JSON</dt><dd>about {number(stats.originalTokens)} estimated input tokens</dd></div>
      <div className="agent-metric"><dt>Compact Markdown</dt><dd>about {number(stats.markdownTokens)} estimated input tokens</dd></div>
      <div className="agent-metric"><dt>Compact JSON</dt><dd>about {number(stats.jsonTokens)} estimated input tokens</dd></div>
      <div className="agent-metric"><dt>Estimated context reduction</dt><dd>Markdown: {reduction(stats.markdownReductionPercent)}; JSON: {reduction(stats.jsonReductionPercent)}</dd></div>
    </dl>
    <p className="muted">Estimates use {stats.method}, the same rough method as AI insights. The reduction is estimated context size only, not a measured coding-agent token, cost or time saving.</p>
    <p className="muted">Strict allowlist: selectors, input values, headers, cookies, credentials, request query strings or fragments, identity keys, absolute paths and unsafe screenshot references are omitted or redacted.</p>
    <div className="agent-actions">
      <button type="button" className="secondary" onClick={() => void copy(evidence.markdown, 'Compact Markdown')}>Copy Markdown</button>
      <button type="button" className="secondary" onClick={() => download(evidence.markdown, evidence.filenames.markdown, 'text/markdown;charset=utf-8')}>Download Markdown</button>
      <button type="button" className="secondary" onClick={() => void copy(evidence.json, 'Compact JSON')}>Copy JSON</button>
      <button type="button" className="secondary" onClick={() => download(evidence.json, evidence.filenames.json, 'application/json;charset=utf-8')}>Download JSON</button>
    </div>
    <p className="agent-status" role="status" aria-live="polite">{message}</p>
    <details>
      <summary>What is included, omitted or redacted</summary>
      <p className="muted">The export uses a strict allowlist. It keeps safe evidence references such as <code>artifact:detection-report.json</code>, <code>finding:&lt;id&gt;</code> and <code>runs/&lt;run&gt;/screenshots/&lt;file&gt;.png</code>. It does not include filesystem paths, headers, cookies, input values, selectors or request query strings.</p>
      <ul>{evidence.omitted.map(item => <li key={item}>{item}</li>)}</ul>
    </details>
  </section>;
}
