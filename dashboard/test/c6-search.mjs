import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { scannerEnvironment } from '../server/bridge.mjs';
import { startDemo } from '../../demo-app/src/server.mjs';
import { launch, close } from '../../dist/engine/browser.js';
import { explore } from '../../dist/engine/explorer.js';
import { createRunner } from '../../dist/engine/runner.js';
import { runDetectionEngine } from '../../dist/detect/engine.js';

const root = resolve(import.meta.dirname, '../..');
Object.assign(process.env, scannerEnvironment());
for (const fixed of [false, true]) {
  const demo = await startDemo({ port: 0, fixed, searchDelay: 'short-slower' });
  const browser = await launch();
  const outDir = join(root, 'runs', `c6-${fixed ? 'fixed' : 'buggy'}-bound-search-${Date.now()}`);
  try {
    await mkdir(outDir, { recursive: true });
    const discovered = await explore(browser, `${demo.origin}/shop`, { maxDepth: 0, maxActions: 8 });
    const actions = discovered.actions.filter(action => action.selector === '#search');
    if (actions.length !== 1) throw new Error(`Expected one search action, got ${actions.length}.`);
    const selected = { ...discovered, actions };
    const binding = {
      id: 'demo-shop-search-results', description: 'Latest search query owns rendered results',
      appliesTo: journey => journey.template === 'rapid-reinput' && journey.steps.some(step => step.selector === '#search'),
      extractRenderedValue: run => /id="rendered-query"[^>]*data-query="([^"]+)"/.exec(run.domHtml)?.[1],
    };
    const runner = createRunner({ browser, origin: demo.origin, outDir });
    const report = await runDetectionEngine(selected, runner, {
      inputOutputBindings: [binding], maxJourneysPerPage: 5, maxReorderPerturbations: 2,
      safetyPolicy: { allowMutations: false, environment: 'production', allowedOrigins: [demo.origin] },
    });
    await writeFile(join(outDir, 'detection-report.json'), JSON.stringify(report, null, 2));
    await writeFile(join(outDir, 'explore.json'), JSON.stringify(selected, null, 2));
    console.log(JSON.stringify({ mode: fixed ? 'fixed' : 'buggy', outDir, stats: report.stats,
      confirmed: report.confirmedFindings.map(f => ({ rules: f.violatedInvariants, reproductions: f.reproductions,
        perturbation: f.failingOrder })), suspected: report.suspectedFindings.length }));
  } finally { await close(browser); await demo.close(); }
}
