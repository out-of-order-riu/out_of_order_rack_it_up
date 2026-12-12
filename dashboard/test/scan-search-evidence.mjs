import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scannerEnvironment } from '../server/bridge.mjs';
import { startDemo } from '../../demo-app/src/server.mjs';
import { launch, close } from '../../dist/engine/browser.js';
import { explore } from '../../dist/engine/explorer.js';
import { createRunner } from '../../dist/engine/runner.js';
import { runDetectionEngine } from '../../dist/detect/engine.js';

Object.assign(process.env, scannerEnvironment());
const demo = await startDemo({ port: 0, fixed: false, searchDelay: 'short-slower' });
const browser = await launch();
const outDir = join(process.cwd(), '..', 'runs', `c5-search-actual-${Date.now()}`);
try {
  await mkdir(outDir, { recursive: true });
  const explored = await explore(browser, demo.origin + '/shop', { maxDepth: 0, maxActions: 8 });
  const actions = explored.actions.filter(action => action.selector === '#search');
  if (actions.length !== 1) throw new Error(`Expected one search action, got ${actions.length}.`);
  const searchOnly = { ...explored, actions };
  const binding = {
    id: 'demo-shop-search-results',
    description: 'Paper & Grain latest search query must own rendered results',
    appliesTo: journey => journey.template === 'rapid-reinput' && journey.steps.some(step => step.selector === '#search'),
    extractRenderedValue: run => /id="rendered-query"[^>]*data-query="([^"]+)"/.exec(run.domHtml)?.[1],
  };
  const runner = createRunner({ browser, origin: demo.origin, outDir });
  const report = await runDetectionEngine(searchOnly, runner, {
    inputOutputBindings: [binding], maxJourneysPerPage: 5, maxReorderPerturbations: 2,
    safetyPolicy: { allowMutations: false, environment: 'production', allowedOrigins: [demo.origin] },
  });
  await writeFile(join(outDir, 'detection-report.json'), JSON.stringify(report, null, 2));
  await writeFile(join(outDir, 'explore.json'), JSON.stringify(searchOnly, null, 2));
  console.log(JSON.stringify({ outDir, origin: demo.origin, actions: actions.length, stats: report.stats,
    confirmed: report.confirmedFindings.map(item => ({ id: item.id, verdict: item.verdict, rules: item.violatedInvariants, perturbation: item.failingOrder, steps: item.journey.steps, requests: item.requestTimeline })),
    suspected: report.suspectedFindings.length }, null, 2));
} finally { await close(browser); await demo.close(); }
