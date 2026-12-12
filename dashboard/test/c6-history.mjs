import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { scannerEnvironment } from '../server/bridge.mjs';
import { startDemo } from '../../demo-app/src/server.mjs';
import { startReactDemo } from '../../demo-app/react/server.mjs';

const root = resolve(import.meta.dirname, '../..');
Object.assign(process.env, scannerEnvironment());
const targets = [
  { name: 'vanilla', start: startDemo },
  { name: 'react', start: startReactDemo },
];
for (const target of targets) {
  for (const fixed of [false, true]) {
    const demo = await target.start({ port: 0, fixed });
    const output = join(root, 'runs', `c6-${fixed ? 'fixed' : 'buggy'}-${target.name}-history-${Date.now()}`);
    try {
      const args = [join(root, 'dist/engine/cli.js'), 'scan', `${demo.origin}/orders`, '--detect',
        '--max-depth', '0', '--max-actions', '10', '--out', output];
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
      const historyFindings = report.findings.filter(f =>
        f.violatedInvariants?.includes('ui-recovery-on-http-failure') && f.failingOrder.kind === 'fail');
      if (fixed) {
        assert.equal(report.findings.length, 0, `${target.name} fixed history confirmed findings`);
        assert.equal(report.suspectedFindings.length, 0, `${target.name} fixed history suspected findings`);
      } else {
        assert.ok(historyFindings.length > 0, `${target.name} buggy history finding missing`);
        for (const finding of historyFindings) {
          assert.deepEqual(finding.reproductions, { passed: 3, total: 3 });
        }
      }
      console.log(JSON.stringify({ target: target.name, mode: fixed ? 'fixed' : 'buggy', output, stats: report.stats,
        confirmed: report.findings.map(f => ({ rules: f.violatedInvariants, reproductions: f.reproductions,
          perturbation: f.failingOrder })), suspected: report.suspectedFindings?.length ?? 0 }));
    } finally { await demo.close(); }
  }
}
