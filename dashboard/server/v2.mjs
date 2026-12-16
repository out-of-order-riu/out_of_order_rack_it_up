// Read-only V2 results for the dashboard, through the same tool handlers the MCP server uses.
// The manifest is chosen by the operator at startup (OUTOFORDER_V2_MANIFEST), never by a web request.
// Needs Node 24+ (node:sqlite); loaded lazily so the V1 dashboard keeps working on older Node.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SLUG = /^[a-z][a-z0-9-]{0,62}$/;

export async function openV2(manifestPath, engineRoot) {
  const load = file => import(pathToFileURL(resolve(engineRoot, 'dist/v2', file)).href);
  const [{ callTool }, { openLedger }, { openEvidenceStore }, { dataDir }] =
    await Promise.all([load('mcp/tools.js'), load('ledger/ledger.js'), load('evidence/store.js'), load('cli/test.js')]);
  const home = dataDir();
  mkdirSync(home, { recursive: true });
  const ledger = openLedger(join(home, 'ledger.sqlite'));
  const store = openEvidenceStore(join(home, 'evidence'));
  return {
    async call(name, input) {
      let manifest;
      try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { return { ok: false, error: { code: 'manifest-invalid', message: 'the V2 manifest cannot be read' } }; }
      const project = manifest?.project;
      if (typeof project !== 'string' || !SLUG.test(project)) return { ok: false, error: { code: 'manifest-invalid', message: 'the V2 manifest has no valid project' } };
      return callTool({ project, manifest, ledger, store }, name, input);
    },
    close() { ledger.close(); },
  };
}
