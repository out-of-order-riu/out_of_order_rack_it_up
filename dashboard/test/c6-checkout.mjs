import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { scannerEnvironment } from '../server/bridge.mjs';
import { startDemo } from '../../demo-app/src/server.mjs';

const root = resolve(import.meta.dirname, '../..');
Object.assign(process.env, scannerEnvironment());
for (const fixed of [false, true]) {
  const demo = await startDemo({ port: 0, fixed, enableReset: true });
  const output = join(root, 'runs', `c6-${fixed ? 'fixed' : 'buggy'}-checkout-${Date.now()}`);
  try {
    const args = [join(root, 'dist/engine/cli.js'), 'scan', `${demo.origin}/checkout`, '--detect',
      '--max-depth', '0', '--max-actions', '4', '--allow-mutations', '--disposable-backend',
      '--environment', 'isolated-disposable', '--reset-url', `${demo.origin}/__reset`,
      '--api-probe', '/api/orders', '--idempotent', '#pay', '--out', output];
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, { cwd: root, env: process.env, shell: false, windowsHide: true });
      let log = '';
      child.stdout.on('data', chunk => { log = (log + chunk).slice(-12000); });
      child.stderr.on('data', chunk => { log = (log + chunk).slice(-12000); });
      child.on('error', reject);
      child.on('close', code => resolve({ code, log }));
    });
    if (result.code !== 0) throw new Error(`Scanner exit ${result.code}: ${result.log}`);
    const report = JSON.parse(await readFile(join(output, 'detection-report.json'), 'utf8'));
    console.log(JSON.stringify({ mode: fixed ? 'fixed' : 'buggy', output, stats: report.stats,
      confirmed: report.findings.map(f => ({ rules: f.violatedInvariants, reproductions: f.reproductions,
        screenshots: f.screenshots, timeline: f.requestTimeline })), suspected: report.suspectedFindings?.length ?? 0 }));
  } finally { await demo.close(); }
}
