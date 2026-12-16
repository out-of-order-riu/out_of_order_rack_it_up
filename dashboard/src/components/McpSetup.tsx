import { useState } from 'react';

const launch = {
  command: '/absolute/path/to/node',
  args: ['/absolute/install/node_modules/outoforder/dist/engine/cli.js', 'test', 'mcp', '--manifest', '/absolute/project/outoforder.v2.json'],
  env: { OUTOFORDER_HOME: '/absolute/path/to/disposable store' },
};

const tools = [
  'coverage_get', 'evidence_get', 'finding_get', 'findings_list', 'project_doctor',
  'run_list', 'runs_compare', 'workflow_list', 'workflow_validate',
];

const profiles = [
  {
    name: 'Codex',
    destination: 'config.toml in your Codex profile',
    evidence: 'Windows app-server reads and reconnect verified. Cancellation remains unverified.',
    template: [
      '[mcp_servers.outoforder]',
      'command = ' + JSON.stringify(launch.command),
      'args = ' + JSON.stringify(launch.args),
      'required = true',
      '',
      '[mcp_servers.outoforder.env]',
      'OUTOFORDER_HOME = ' + JSON.stringify(launch.env.OUTOFORDER_HOME),
    ].join('\n'),
  },
  {
    name: 'Claude Code',
    destination: 'mcp.json for claude --strict-mcp-config --mcp-config /absolute/path/to/mcp.json',
    evidence: 'Prior Windows connection check only. Authenticated tool calls unverified.',
    template: JSON.stringify({ mcpServers: { outoforder: { type: 'stdio', ...launch } } }, null, 2),
  },
  {
    name: 'Antigravity CLI',
    destination: '.gemini/config/mcp_config.json in the CLI profile',
    evidence: 'Prior Windows CLI reads, reconnect and cancellation verified. Desktop app untested.',
    template: JSON.stringify({ mcpServers: { outoforder: {
      ...launch, tools: Object.fromEntries(tools.map(name => [name, { eager: true }])),
    } } }, null, 2),
  },
];

function Template({ profile }: { profile: typeof profiles[number] }) {
  const [feedback, setFeedback] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(profile.template);
      setFeedback('Template copied. Replace the example paths before connecting.');
    } catch {
      setFeedback('Clipboard unavailable. Select the template and copy manually.');
    }
  }
  return <>
    <p><strong>{profile.destination}</strong></p>
    <p className="muted">{profile.evidence}</p>
    <pre tabIndex={0} aria-label="MCP configuration">{profile.template}</pre>
    <button className="secondary" type="button" onClick={() => void copy()}>Copy configuration</button>
    <span role="status">{feedback}</span>
  </>;
}

export function McpSetup() {
  const [index, setIndex] = useState(0);
  return <details className="panel mcp-setup">
    <summary>Connect a coding agent · read-only MCP</summary>
    <p>Run authorized tests locally. Your agent can read project history and inspect evidence through nine tools.
      This interface cannot launch tests or scans, control a browser or edit your project.</p>
    <p>Install the candidate tarball locally with Node 24+. The original registry release lacks this integration.
      Replace all paths with absolute paths to Node, the installed CLI, your V2 manifest and the same private
      data directory used for the run. On Windows use forward slashes and node.exe.</p>
    <label>Client
      <select value={index} onChange={event => setIndex(Number(event.target.value))}>
        {profiles.map((profile, i) => <option key={profile.name} value={i}>{profile.name}</option>)}
      </select>
    </label>
    <Template key={index} profile={profiles[index]} />
    <h3>First read</h3>
    <p>Restart the client. Ask it to call <code>project_doctor</code>, then <code>run_list</code>.
      Use a returned job ID with <code>findings_list</code>, then pass that job ID and a case ID to <code>finding_get</code>.</p>
    <p>Recorded calibration example · <code>search-buggy</code> broke <code>results-show-latest</code>.
      If history is empty, check the manifest directory, project name and data directory. Reconnect using
      the same job ID to refresh a pending verdict.</p>
    <p className="muted">Only connect a trusted client. It may share the summaries it reads with its model provider.</p>
  </details>;
}
