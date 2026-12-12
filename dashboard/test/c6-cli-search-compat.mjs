import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { scannerEnvironment } from '../server/bridge.mjs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { startDemo } from '../../demo-app/src/server.mjs';
import { startReactDemo } from '../../demo-app/react/server.mjs';
import { normalizeReport } from '../src/features/report/report.ts';
import { exportRegression } from '../src/features/report/export.ts';

const dashboard = dirname(dirname(fileURLToPath(import.meta.url)));
const root = resolve(dashboard, '..');
const bindingsFile = join(root, 'demo-app', 'outoforder.bindings.json');
const cli = join(root, 'dist', 'engine', 'cli.js');
const browserEnv = scannerEnvironment();
Object.assign(process.env, browserEnv);

function run(command, args, cwd, env = browserEnv) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, env, shell: false, windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', rejectRun);
    child.on('close', code => resolveRun({ code, output }));
  });
}

async function verifyReportUiImport(outDir, report) {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  const browser = await chromium.launch();
  try {
    const port = server.httpServer.address().port;
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    const pngPaths = [...new Set(
      report.confirmed
        .flatMap(f => [f.screenshots?.baseline, f.screenshots?.failing])
        .filter(Boolean)
        .map(p => join(outDir, 'screenshots', p.split('/').at(-1))),
    )];
    await page.locator('input[type=file]').setInputFiles([
      ...['detection-report.json', 'scope.json', 'explore.json', 'findings.json'].map(n => join(outDir, n)),
      ...pngPaths,
    ]);
    await page.getByText('Verified via local development host').waitFor();
    await page
      .locator('.finding', { hasText: 'input-output-binding:demo-shop-search-results' })
      .getByRole('button')
      .click();
    assert.equal(await page.getByText('3/3 reproduced').isVisible(), true);
    await page.getByRole('heading', { name: 'Request timeline' }).waitFor();
    const baselineImg = page.getByRole('img', { name: 'baseline screenshot evidence' });
    const failingImg = page.getByRole('img', { name: 'failing screenshot evidence' });
    await baselineImg.waitFor();
    await failingImg.waitFor();
    assert.ok(await baselineImg.evaluate(el => el.complete && el.naturalWidth > 0), 'baseline PNG decoded');
    assert.ok(await failingImg.evaluate(el => el.complete && el.naturalWidth > 0), 'failing PNG decoded');
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download Playwright test' }).click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /^outoforder-search-.*\.spec\.ts$/);
  } finally {
    await browser.close();
    await server.close();
  }
}

const scenarios = [
  { target: 'vanilla', label: 'vanilla-default', start: opts => startDemo({ port: 0, ...opts }), searchDelay: '' },
  { target: 'vanilla', label: 'vanilla-short-slower', start: opts => startDemo({ port: 0, ...opts }), searchDelay: 'short-slower' },
  { target: 'react', label: 'react-default', start: opts => startReactDemo({ port: 0, ...opts }), searchDelay: '' },
];

for (const scenario of scenarios) {
  const buggy = await scenario.start({ fixed: false, searchDelay: scenario.searchDelay });
  const runName = `c6-cli-${scenario.label}-${Date.now()}`;
  const outDir = join(root, 'runs', runName);
  const generatedFile = join(dashboard, 'test', `c6-cli-${scenario.label}.generated.spec.ts`);

  try {
    const cliResult = await run(
      process.execPath,
      [cli, 'scan', `${buggy.origin}/shop`, '--detect', '--max-depth', '0', '--max-actions', '6', '--bindings', bindingsFile, '--out', outDir],
      root,
    );
    assert.equal(cliResult.code, 0, `CLI failed (${scenario.label}): ${cliResult.output}`);

    const [detectionJson, scopeJson, exploreJson, findingsJson] = await Promise.all([
      readFile(join(outDir, 'detection-report.json'), 'utf8'),
      readFile(join(outDir, 'scope.json'), 'utf8'),
      readFile(join(outDir, 'explore.json'), 'utf8'),
      readFile(join(outDir, 'findings.json'), 'utf8'),
    ]);

    const report = normalizeReport([
      { name: 'detection-report.json', value: JSON.parse(detectionJson) },
      { name: 'scope.json', value: JSON.parse(scopeJson) },
      { name: 'explore.json', value: JSON.parse(exploreJson) },
      { name: 'findings.json', value: JSON.parse(findingsJson) },
    ]);

    const searchFinding = report.confirmed.find(item =>
      item.rules.includes('input-output-binding:demo-shop-search-results'));
    assert.ok(searchFinding, `Expected confirmed search finding (${scenario.label})`);
    assert.equal(searchFinding.reproductions?.passed, 3);
    assert.equal(searchFinding.reproductions?.total, 3);
    assert.equal(searchFinding.perturbation?.kind, 'reorder');
    assert.deepEqual(searchFinding.perturbation?.deliveryOrder, [1, 0]);
    assert.equal(searchFinding.failingRequests?.length, 2);
    assert.ok(searchFinding.failingRequests.every(req => Boolean(req.identityKey)));
    assert.match(searchFinding.screenshots?.baseline ?? '', new RegExp(`^runs/${runName}/screenshots/[^/]+\\.png$`));
    assert.match(searchFinding.screenshots?.failing ?? '', new RegExp(`^runs/${runName}/screenshots/[^/]+\\.png$`));
    assert.ok(existsSync(join(root, searchFinding.screenshots.baseline)));
    assert.ok(existsSync(join(root, searchFinding.screenshots.failing)));

    if (scenario.label === 'vanilla-default') {
      await verifyReportUiImport(outDir, report);
    }

    const exported = exportRegression(searchFinding);
    assert.ok('source' in exported, `Expected exportable search finding (${scenario.label}): ${'reason' in exported ? exported.reason : ''}`);
    await writeFile(generatedFile, exported.source, 'utf8');

    const typecheckResult = await run(
      process.execPath,
      [
        join(dashboard, 'node_modules/typescript/bin/tsc'),
        '--noEmit', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'Bundler',
        '--types', 'node', '--typeRoots', '../node_modules/@types', '--skipLibCheck', generatedFile,
      ],
      dashboard,
    );
    assert.equal(typecheckResult.code, 0, `TypeScript check failed (${scenario.label}): ${typecheckResult.output}`);

    const buggyFresh = await scenario.start({ fixed: false });
    try {
      const res = await run(
        process.execPath,
        [join(dashboard, 'node_modules/playwright/cli.js'), 'test', `test/${generatedFile.split(/[\\/]/).at(-1)}`, '--reporter=line', '--workers=1'],
        dashboard,
        { ...browserEnv, TARGET_URL: buggyFresh.origin },
      );
      assert.notEqual(res.code, 0, `Expected red failure on buggy (${scenario.label})`);
      assert.match(res.output, /toHaveAttribute|toEqual/, `Buggy failure did not hit expected assertion (${scenario.label}): ${res.output}`);
    } finally { await buggyFresh.close(); }

    const fixedFresh = await scenario.start({ fixed: true, searchDelay: scenario.searchDelay });
    try {
      const res = await run(
        process.execPath,
        [join(dashboard, 'node_modules/playwright/cli.js'), 'test', `test/${generatedFile.split(/[\\/]/).at(-1)}`, '--reporter=line', '--workers=1'],
        dashboard,
        { ...browserEnv, TARGET_URL: fixedFresh.origin },
      );
      assert.equal(res.code, 0, `Expected green pass on fixed (${scenario.label}): ${res.output}`);
    } finally { await fixedFresh.close(); }

    console.log(JSON.stringify({
      scenario: scenario.label,
      runName,
      findingId: searchFinding.id,
      rules: searchFinding.rules,
      reproductions: searchFinding.reproductions,
      perturbation: searchFinding.perturbation,
      screenshots: searchFinding.screenshots,
      exportedFilename: exported.filename,
      redOnBuggy: true,
      greenOnFixed: true,
    }));
  } finally {
    await rm(generatedFile, { force: true });
    await buggy.close();
  }
}

// Verify React fixed mode with --bindings emits 0 search violations
const reactFixed = await startReactDemo({ port: 0, fixed: true, searchDelay: 'short-slower' });
const reactFixedOut = join(root, 'runs', `c6-cli-react-fixed-${Date.now()}`);
try {
  const res = await run(
    process.execPath,
    [cli, 'scan', `${reactFixed.origin}/shop`, '--detect', '--max-depth', '0', '--max-actions', '6', '--bindings', bindingsFile, '--out', reactFixedOut],
    root,
  );
  assert.equal(res.code, 0, `React fixed CLI failed: ${res.output}`);
  const fixedReport = JSON.parse(await readFile(join(reactFixedOut, 'detection-report.json'), 'utf8'));
  assert.equal(
    fixedReport.confirmedFindings.some(f =>
      f.type === 'race-reorder' || (f.violatedInvariants ?? []).includes('input-output-binding:demo-shop-search-results')),
    false,
    'React fixed mode violated search binding',
  );
  assert.equal(fixedReport.suspectedFindings.some(f => f.type === 'race-reorder'), false, 'React fixed mode emitted suspected race-reorder');
  console.log(JSON.stringify({ scenario: 'react-fixed-short-slower', searchConfirmed: 0, searchSuspected: 0 }));
} finally {
  await reactFixed.close();
}
