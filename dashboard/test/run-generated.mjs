import { spawn } from 'node:child_process';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { scannerEnvironment } from '../server/bridge.mjs';
import { startDemo } from '../../demo-app/src/server.mjs';
import { normalizeReport } from '../src/features/report/report.ts';
import { exportRegression } from '../src/features/report/export.ts';

const dashboard = dirname(dirname(fileURLToPath(import.meta.url)));
const cases = [
  'search', 'checkout', 'history',
];
const selected = process.argv[2];
const casesToRun = selected ? cases.filter(name => name === selected) : cases;
if (!casesToRun.length) throw new Error('Unknown case.');
const evidence = JSON.parse(await readFile(join(dashboard, 'test', 'scan-evidence.json'), 'utf8')).findings;

function execute(file, origin) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(dashboard, 'node_modules/playwright/cli.js'), 'test', `test/${file.split(/[\\/]/).at(-1)}`, '--reporter=line', '--workers=1'], {
      cwd: dashboard, env: { ...scannerEnvironment(), TARGET_URL: origin }, shell: false,
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
  });
}

function typecheck(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(dashboard, 'node_modules/typescript/bin/tsc'), '--noEmit', '--target', 'ES2022',
      '--module', 'ESNext', '--moduleResolution', 'Bundler', '--types', 'node', '--typeRoots', '../node_modules/@types',
      '--skipLibCheck', file], { cwd: dashboard, shell: false });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
  });
}

for (const name of casesToRun) {
  const finding = normalizeReport([{ name: 'finding.json', value: evidence[name] }]).confirmed[0];
  if (!finding) throw new Error(`No confirmed ${name} finding.`);
  const generated = exportRegression(finding);
  if (!('source' in generated)) throw new Error(generated.reason);
  const file = join(dashboard, 'test', `c5-${name}.generated.spec.ts`);
  await writeFile(file, generated.source);
  try {
    const checked = await typecheck(file);
    if (checked.code !== 0) throw new Error(`Generated ${name} TypeScript invalid:\n${checked.output}`);
    console.log(`${name} TypeScript valid`);
    for (const fixed of [false, true]) {
      const demo = await startDemo({ port: 0, fixed });
      try {
        const result = await execute(file, demo.origin);
        console.log(`${name} ${fixed ? 'fixed' : 'buggy'} exit ${result.code}\n${result.output}`);
        if (fixed ? result.code !== 0 : result.code === 0) throw new Error(`Unexpected ${name} ${fixed ? 'fixed' : 'buggy'} result.`);
        const intended = name === 'checkout'
          ? /UI must prevent a duplicate network POST|same idempotency key must return the first order/.test(result.output)
          : name === 'search'
            ? /toHaveAttribute|toEqual/.test(result.output)
            : /toBeHidden|toBeVisible/.test(result.output);
        if (!fixed && !intended) {
          throw new Error(`Buggy ${name} did not fail at the intended assertion.`);
        }
      } finally { await demo.close(); }
    }
  } finally { await rm(file, { force: true }); }
}
