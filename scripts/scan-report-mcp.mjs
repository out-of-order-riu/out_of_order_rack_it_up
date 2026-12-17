import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const [runFolder] = process.argv.slice(2);
if (!runFolder) throw new Error('Pass the path to a completed OutOfOrder scan folder.');

const directory = resolve(runFolder);
const [scope, report] = await Promise.all(
  ['scope.json', 'detection-report.json'].map(async (file) =>
    JSON.parse(await readFile(resolve(directory, file), 'utf8'))),
);

function publicUrl(value) {
  const url = new URL(value);
  return `${url.origin}${url.pathname}`;
}

const findings = report.confirmedFindings.map((finding) => {
  const index = finding.failingOrder?.requestIndex;
  const request = finding.requestTimeline?.find((entry) => entry.index === index);
  const baseline = finding.baselineTimeline?.find((entry) => entry.index === index);
  return {
    id: finding.id,
    verdict: finding.verdict,
    page: publicUrl(finding.journey.pageUrl),
    request: request && {
      method: request.method,
      url: publicUrl(request.url),
      baselineStatus: baseline?.status,
      failingStatus: request.status,
      injectedFailure: request.failedMode,
    },
    reproduction: finding.reproductions,
    violatedRules: finding.violatedInvariants,
  };
});

const server = new McpServer({ name: 'outoforder-scan-report', version: '1.0.0' });
server.registerTool('scan_report_get', {
  description: 'Read confirmed findings from the selected completed OutOfOrder Automatic testing scan.',
  inputSchema: {},
  annotations: { readOnlyHint: true, openWorldHint: false },
}, async () => {
  const evidence = { target: publicUrl(scope.target), verifiedAt: scope.verifiedAt, findings };
  return { content: [{ type: 'text', text: JSON.stringify(evidence, null, 2) }] };
});

await server.connect(new StdioServerTransport());
