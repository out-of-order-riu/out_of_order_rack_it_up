// Read-only V2 results for the dashboard, through the same tool handlers the MCP server uses.
// The manifest is chosen by the operator at startup (OUTOFORDER_V2_MANIFEST), never by a web request.
// Needs Node 24+ (node:sqlite); loaded lazily so the V1 dashboard keeps working on older Node.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function openV2(manifestPath, engineRoot) {
  const load = file => import(pathToFileURL(resolve(engineRoot, 'dist/v2', file)).href);
  const [{ readProjectTool }, { openLedger }, { openEvidenceStore }, { dataDir, versions }, { bindProject }] =
    await Promise.all([load('coordinator/readEndpoint.js'), load('ledger/ledger.js'), load('evidence/store.js'), load('cli/test.js'), load('mcp/project.js')]);
  const home = dataDir();
  const bound = bindProject(manifestPath, home, versions());
  mkdirSync(home, { recursive: true });
  const store = openEvidenceStore(join(home, 'evidence'));
  const ledger = openLedger(join(home, 'ledger.sqlite'));
  const ctx = { ...bound, ledger, store };
  return {
    call(name, input) { return readProjectTool(ctx, name, input); },
    close() { ledger.close(); },
  };
}
