#!/usr/bin/env node
import { createRequire } from 'node:module';
import { open, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Command } from 'commander';
import { close, launch } from './browser.js';
import { recordedPlan } from './recorder.js';
import { accessibilityModule, auditUrl, pendingAudit, type Modules } from './accessibility.js';
import { parseGuided, guidedEvidence, pairEvidence, queryPair } from './guided.js';
import { evaluateSafetyPolicy, runDetectionEngine } from '../detect/engine.js';
import { loadBindingsFile } from '../detect/bindingsConfig.js';
import type { BackendEnvironment, InputOutputBinding } from '../contracts.js';
import { explore } from './explorer.js';
import { createRunner } from './runner.js';
import { createLimiter, initToken, isInScope, isLocalHost, loadToken, verifyTarget, writeAuditLog } from './scope.js';
import { registerTestCommands } from '../v2/cli/test.js';
import { registerRaceCommand } from '../race/race.js';

const program = new Command();
const manifest = createRequire(import.meta.url)('../../package.json') as { version: string };
program.version(manifest.version);
for (const [command, description] of Object.entries({
  setup: 'install Playwright Chromium headless shell',
  dashboard: 'serve the local production dashboard',
  demo: 'serve the dashboard and isolated Paper & Grain fixture',
})) {
  program.command(command).description(description).action(async () => {
    try {
      const runtime = new URL('../../production.mjs', import.meta.url);
      const launcher = await import(runtime.href) as { start(name: string): Promise<unknown> };
      await launcher.start(command);
    } catch (error) {
      program.error(error instanceof Error ? error.message : String(error));
    }
  });
}
program.name('outoforder').description('OutOfOrder async reliability scanner');
registerRaceCommand(program);
registerTestCommands(program);

program
  .command('init')
  .description('create the scan token (.outoforder/token) and print how to publish it')
  .action(async () => {
    const { token, path, created } = await initToken();
    console.log(`${created ? 'Created' : 'Existing'} token file: ${path}`);
    console.log('To scan a non-local target, publish the token on it in ONE of these ways:');
    console.log(`  1. Serve /.well-known/outoforder.txt containing: ${token}`);
    console.log(`  2. Add <meta name="outoforder-verify" content="${token}"> to the start page`);
  });

program
  .command('scan')
  .argument('<url>', 'application URL to scan')
  .option('--max-depth <n>', 'maximum crawl depth', '3')
  .option('--max-actions <n>', 'maximum actions to try', '50')
  .option('--out <dir>', 'output directory', 'runs')
  .option('--headed', 'show the browser window', false)
  .option('--dependent', 'probe newly visible fixture controls (read-only IPv4 loopback only)', false)
  .option('--detect', 'after exploring, run Member 2 detection through the real browser', false)
  .option('--stretch', 'include hung-request and navigate-away detectors', false)
  .option('--api-probe <path>', 'GET path recorded as apiState (repeatable)', (v: string, prev: string[]) => [...prev, v], [] as string[])
  .option('--seed-url <url>', 'extra in-scope page to crawl (repeatable)', (v: string, prev: string[]) => [...prev, v], [] as string[])
  .option('--reset-url <url>', 'same-origin POST endpoint that resets a disposable backend before mutating runs')
  .option('--storage-state <file>', 'Playwright storageState JSON (logged-in session) used for crawl and runs')
  .option('--environment <env>', 'declare the target backend: mock-synthetic | isolated-disposable | shared | production | unknown (mutation tests need one of the first two)', 'unknown')
  .option('--disposable-backend', 'explicitly declare that the target backend is disposable/isolated (required in addition to --allow-mutations)', false)
  .option('--allow-mutations', 'allow state-changing requests during crawl and detection (needs --disposable-backend, --environment isolated-disposable|mock-synthetic, and a same-origin --reset-url)', false)
  .option('--idempotent <labelOrSelector>', 'mark an action whose repeat must NOT create a second record, e.g. a checkout button (repeatable). Needed to CONFIRM double-submit.', (v: string, prev: string[]) => [...prev, v], [] as string[])
  .option('--bindings <file>', 'JSON file declaring explicit input/output semantic bindings for confirmation')
  .option('--allow-destructive', 'allow clicking logout/delete-style controls', false)
  .action(async (url: string, opts: { dependent:boolean; out: string; headed: boolean; allowDestructive: boolean; maxDepth: string; maxActions: string; detect: boolean; stretch: boolean; apiProbe: string[]; seedUrl: string[]; resetUrl?: string; storageState?: string; environment: BackendEnvironment; disposableBackend: boolean; allowMutations: boolean; idempotent: string[]; bindings?: string }) => {
    if (opts.dependent && (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url) || opts.allowDestructive || opts.allowMutations)) {
      throw new Error('Dependent discovery requires read-only loopback QA');
    }
    const verdict = await verifyTarget(url, await loadToken());
    if (!verdict.allowed || !verdict.method || !verdict.origin) {
      console.error(verdict.reason);
      process.exitCode = 1;
      return;
    }
    if (opts.resetUrl !== undefined && !isInScope(opts.resetUrl, verdict.origin)) {
      console.error(`Refusing scan: --reset-url "${opts.resetUrl}" is outside verified origin ${verdict.origin}`);
      process.exitCode = 1;
      return;
    }
    for (const [flag, value] of [['--max-depth', opts.maxDepth], ['--max-actions', opts.maxActions]] as const) {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0) {
        console.error(`Invalid ${flag} "${value}": expected a non-negative integer.`);
        process.exitCode = 1;
        return;
      }
    }
    // mock-synthetic skips the reset requirement, so it is only trustworthy for local targets.
    if (opts.allowMutations && opts.environment === 'mock-synthetic' && !isLocalHost(new URL(verdict.origin).hostname)) {
      console.error('Refusing --allow-mutations: --environment mock-synthetic is limited to local hosts. Use isolated-disposable with a same-origin --reset-url.');
      process.exitCode = 1;
      return;
    }
    const isIsolatedEnv =
      opts.environment === 'isolated-disposable' || opts.environment === 'mock-synthetic';
    const hasVerifiedIsolationConfig =
      opts.disposableBackend &&
      isIsolatedEnv &&
      (opts.environment === 'mock-synthetic' || opts.resetUrl !== undefined);

    if (opts.allowMutations && !hasVerifiedIsolationConfig) {
      console.error(
        'Refusing --allow-mutations: requires --disposable-backend, --environment isolated-disposable|mock-synthetic, and a same-origin --reset-url (for isolated-disposable).',
      );
      process.exitCode = 1;
      return;
    }

    let inputOutputBindings: InputOutputBinding[] = [];
    if (opts.bindings !== undefined) {
      try {
        inputOutputBindings = await loadBindingsFile(resolve(process.cwd(), opts.bindings));
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
        return;
      }
    }

    const outDir = resolve(process.cwd(), opts.out);
    await mkdir(outDir, { recursive: true });
    const limiter = createLimiter();
    await writeAuditLog(resolve(outDir, 'scope.json'), {
      target: url,
      origin: verdict.origin,
      method: verdict.method,
      reason: verdict.reason,
      verifiedAt: new Date().toISOString(),
      limits: { ...limiter.limits, allowDestructive: opts.allowDestructive },
    });
    console.log(`Scope verified (${verdict.method}): ${verdict.origin}`);
    const browser = await launch({ headed: opts.headed });
    try {
      const result = await explore(browser, url, {
        maxDepth: Number(opts.maxDepth),
        dependent:opts.dependent && !opts.allowMutations,
        maxActions: Number(opts.maxActions),
        // Discovery is strictly read-only even when --allow-mutations is enabled for detection.
        allowMutations: false,
        allowDestructive: opts.allowDestructive,
        seedUrls: opts.seedUrl,
        ...(opts.storageState !== undefined ? { storageState: opts.storageState } : {}),
        log: (m) => {
          console.log(`  ${m}`);
        },
      });
      const file = resolve(outDir, 'explore.json');
      await writeFile(file, JSON.stringify(result, null, 2) + '\n', 'utf8');
      const asyncCount = result.actions.filter((a) => a.async).length;
      console.log(`Explored ${result.actions.length} actions (${asyncCount} async) -> ${file}`);

      if (opts.detect) {
        const runner = createRunner({
          browser,
          origin: verdict.origin,
          outDir,
          limiter,
          allowMutations: opts.allowMutations,
          requireResetForMutations: opts.environment !== 'mock-synthetic',
          ...(opts.storageState !== undefined ? { storageState: opts.storageState } : {}),
          ...(opts.allowMutations && opts.resetUrl !== undefined ? { resetUrl: opts.resetUrl } : { resetUrl: null }),
          ...(opts.apiProbe.length > 0 ? { apiProbes: opts.apiProbe } : {}),
        });
        const annotated = { ...result, actions: result.actions.map((a) => (opts.idempotent.includes(a.label) || opts.idempotent.includes(a.selector) ? { ...a, mutationSemantics: 'idempotent' as const } : a)) };
        const report = await runDetectionEngine(annotated, runner, {
          includeStretch: opts.stretch,
          outputPath: resolve(outDir, 'findings.json'),
          executorSupportsCancellation: true,
          ...(inputOutputBindings.length > 0 ? { inputOutputBindings } : {}),
          safetyPolicy: {
            allowMutations: opts.allowMutations,
            environment: opts.environment,
            isolationVerified: hasVerifiedIsolationConfig,
            allowedOrigins: [verdict.origin],
          },
        });
        await writeFile(resolve(outDir, 'detection-report.json'), JSON.stringify({
          ...report,
          modules: {
            workflow:{status:'inconclusive',reason:'no-declared-outcome'},
            reliability:report.coverage?.journeys.some(j=>j.completedComparisons > 0)
              ? {status:report.coverage.journeys.every(j=>j.disposition === 'evaluated') ? 'completed' : 'partial'}
              : {status:'inconclusive',reason:report.coverage?.journeys.length ? 'no-completed-comparison' : 'no-eligible-journeys'},
            accessibility:{status:'not-requested'},
          } satisfies Modules,
          workflow: {
            source: 'automatic',
            discovered: result.actions.length,
            attempted: report.coverage?.journeys.filter(j => j.workflow?.attempted).length ?? 0,
            replays: report.coverage?.journeys.reduce((n, j) => n + (j.workflow?.completedReplays ?? 0), 0) ?? 0,
            observed: 0,
            evaluation: 'inconclusive',
            reason: 'no-declared-outcome',
          },
        }, null, 2) + '\n', 'utf8');
        console.log(JSON.stringify({ stats: report.stats, findings: report.findings.map((f) => ({ id: f.id, type: f.type, verdict: f.verdict, reproductions: f.reproductions, summary: f.summary })) }, null, 2));
      }
    } finally {
      await close(browser);
    }
  });

async function readWorkflowInput() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 8192) throw new Error('Guided file too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readPlan(path: string, limit: number) {
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error('Expected a small regular file');
    return await file.readFile('utf8');
  } finally { await file.close(); }
}

program.command('a11y <url>')
  .description('Check one authorized local page with axe-core, independent of any guided workflow')
  .option('--out <dir>', 'output directory', 'runs')
  .option('--headed', 'show the browser window', false)
  .option('--storage-state <file>', 'Playwright storageState JSON (logged-in session) for pages behind a login')
  .requiredOption('--authorized-local-qa', 'confirm permission to test this loopback page')
  .action(async (url: string, opts: {out:string; headed:boolean; storageState?:string}) => {
    const scope = await verifyTarget(url, undefined);
    if (!scope.allowed || !scope.origin || scope.method !== 'localhost') {
      console.error(scope.reason || 'Accessibility QA refused: only loopback targets are enabled.');
      process.exitCode = 1;
      return;
    }
    const outDir = resolve(process.cwd(), opts.out, 'a11y-' + String(Date.now()));
    await mkdir(outDir, {recursive:true});
    await writeAuditLog(resolve(outDir,'scope.json'), {
      target:url, origin:scope.origin, method:scope.method, reason:scope.reason,
      verifiedAt:new Date().toISOString(), limits:{...createLimiter().limits,allowDestructive:false},
    });
    const browser = await launch({headed:opts.headed});
    try {
      const accessibility = await auditUrl(browser, url, scope.origin, opts.storageState);
      const modules: Modules = {workflow:{status:'not-requested'}, reliability:{status:'not-requested'},
        accessibility:accessibilityModule(accessibility)};
      await writeFile(resolve(outDir,'detection-report.json'),
        JSON.stringify({findings:[], accessibility, modules}, null, 2) + '\n', 'utf8');
      console.log(outDir, JSON.stringify({accessibility:modules.accessibility,
        violations:accessibility.violations.map(({id,impact,count}) => ({id,impact,count}))}));
      if (modules.accessibility.status !== 'completed') process.exitCode = 2;
    } finally { await close(browser); }
  });

program.command('guided <url>')
  .description('Check a read-only loopback workflow and optionally evaluate failure recovery')
  .option('--evaluate', 'evaluate a final-step GET abort through the detector', false)
  .option('--storage-state <file>', 'existing synthetic fixture Playwright session')
  .option('--latest-query <parameter>', 'compare forward and reversed overlapping search GETs')
  .option('--repeatable-date', 'use reproducible browser Date values for paired inputs', false)
  .option('--recording <file>', 'Chrome Recorder JSON with simple ID actions')
  .option('--axe', 'check six accessibility rules in a separate guided replay', false)
  .option('--trace', 'save a private Playwright trace of the first injected trial', false)
  .requiredOption('--workflow <file>', 'local plan, or independent expectations when using --recording')
  .requiredOption('--authorized-local-qa', 'confirm permission for this disposable loopback fixture')
  .action(async (url: string, opts: {trace:boolean;axe:boolean;recording?:string;latestQuery?:string;repeatableDate:boolean;workflow:string; evaluate:boolean; storageState?:string}) => {
    if (opts.trace && !opts.evaluate) throw new Error('--trace requires --evaluate');
    const raw = opts.workflow === '-' ? await readWorkflowInput() : await readPlan(opts.workflow, 8192);
    const plan = opts.recording === undefined ? parseGuided(url, raw)
      : recordedPlan(url, await readPlan(opts.recording, 65536), raw);
    if (plan.outcome.visibleOnly && opts.evaluate) throw new Error('Reliability requires an explicit final-step GET path');
    if ((opts.repeatableDate && !opts.latestQuery) || (opts.latestQuery && !opts.evaluate)) {
      throw new Error('Latest-query testing requires --evaluate and a paired declaration');
    }
    const pair = opts.latestQuery ? queryPair(plan,opts.latestQuery,opts.repeatableDate?Date.now():undefined) : undefined;
    if (pair) {
      plan.journey.name='Developer-declared latest search result';
      plan.journey.template='rapid-reinput';
    }
    const scope = await verifyTarget(url, undefined);
    if (!scope.allowed || !scope.origin || scope.method !== 'localhost' ||
      !evaluateSafetyPolicy(plan.journey, {kind:'none'}, {
        allowMutations:false, allowedOrigins:[scope.origin],
      }).allowed) throw new Error('Guided QA refused');
    const outDir = resolve('runs', 'guided-' + String(Date.now()));
    await mkdir(resolve('runs'), {recursive:true});
    await mkdir(outDir);
    const limiter = createLimiter();
    await writeAuditLog(resolve(outDir,'scope.json'), {
      target:url, origin:scope.origin, method:scope.method, reason:scope.reason,
      verifiedAt:new Date().toISOString(), limits:{...limiter.limits,allowDestructive:false},
    });
    const browser = await launch();
    try {
      const runnerOptions = {browser,origin:scope.origin,outDir,limiter,
        queryPair:pair, storageState:opts.storageState, allowMutations:false, resetUrl:null, guidedOutcome:plan.outcome, crashRetries:0};
      const trace = opts.trace ? {saved:false} : undefined;
      let failure: string | undefined;
      const runner = createRunner({...runnerOptions,trace});
      const checks: ReturnType<typeof guidedEvidence>[] = [];
      const observations: ReturnType<typeof pairEvidence>[] = [];
      const trials: {status?:string; applied:boolean; screenshot:string}[] = [];
      const shownOnFailure: boolean[] = [];
      const report = opts.evaluate ? await runDetectionEngine({baseUrl:url,exploredAt:new Date().toISOString(),actions:[]},
        async (journey,p,context) => {
          const run = await runner(journey,p,context);
          if (pair) {
            const observed = pairEvidence(run,pair);
            observations.push(observed);
            if (!observed.valid && run.execution?.status==='ok') {
              run.execution.status='replay-failed';
              run.execution.failureReason='Missing paired GETs, overlap, expected delivery order or bound output';
            }
          }
          if (p.kind === 'none') {
            const evidence = guidedEvidence(run,plan);
            checks.push(evidence);
            if (evidence.reason !== 'observed') failure = run.execution?.failureReason ?? evidence.reason;
            if (evidence.reason !== 'observed' && run.execution?.status === 'ok') {
              run.execution.status = 'replay-failed';
              run.execution.failureReason = evidence.reason;
            }
          } else {
            trials.push({status:run.execution?.status,applied:run.execution?.perturbationApplied === true,
              screenshot:run.screenshotPath});
            if (plan.outcome.failureNotText && run.domHtml && run.execution?.perturbationApplied === true && run.execution.status === 'ok')
              shownOnFailure.push(run.visibleText.includes(plan.outcome.failureNotText));
          }
          return run;
        }, {
          guidedFailure:{journey:plan.journey,path:plan.outcome.path,reorder:!!pair},
          inputOutputBindings:pair ? [{
            id:'declared-latest-query',description:'Latest visible result must match the latest input',
            extractRenderedValue:run=>{
              const observation = pairEvidence(run,pair);
              if (!observation.valid) return undefined;
              return pair.values[observation.rendered==='latest'?1:0];
            },
          }] : [],
          executorSupportsCancellation:true, safetyPolicy:{allowMutations:false,allowedOrigins:[scope.origin]},
          budget:{executionTimeoutMs:15000,maxTotalExperiments:16},
        }) : undefined;
      for (let i=0; !report && i<3; i++) {
        const run = await runner(plan.journey,{kind:'none'});
        const evidence = guidedEvidence(run,plan);
        checks.push(evidence);
        if (evidence.reason !== 'observed') { failure = run.execution?.failureReason ?? evidence.reason; break; }
      }
      const observed = checks.filter(c=>c.reason === 'observed').length;
      const detail = report?.coverage?.journeys[0];
      const evaluated = detail?.disposition === 'evaluated' && detail.completedComparisons > 0;
      const reliability = report ? {
        mode:pair?'reorder':'abort',
        ...(pair ? {observations, clientEpoch:pair.epoch, parameter:pair.parameter,
          expected:plan.outcome.text, previous:plan.outcome.previousText, inputs:pair.values} : {}),
        ...(plan.outcome.failureNotText && evaluated && observed === 3 && shownOnFailure.length > 0 &&
          shownOnFailure.length === trials.length ? {failureCheck:{text:plan.outcome.failureNotText,
          status:shownOnFailure.some(Boolean) ? 'violated' : 'passed'}} : {}),
        trials, ineligible:detail?.ineligiblePerturbations ?? 0, comparisons:detail?.completedComparisons ?? 0,
        status:evaluated ? 'evaluated':'inconclusive',
      } : undefined;
      const assertion = {reviewed:plan.reviewed,kind:plan.outcome.visibleOnly ? (plan.journey.steps.length ? 'transition' : 'page') : 'get',
        expected:plan.outcome.text, also:plan.outcome.also?.text, path:plan.outcome.path || undefined};
      const workflow = {source:'developer-supplied',assertion,reliability, discovered:0, attempted:checks.length,
        evaluation:observed === 3 ? 'completed' : 'inconclusive',
        replays:checks.filter(c=>c.replay).length, observed, reason:checks.at(-1)?.reason, checks};
      let accessibility = opts.axe ? pendingAudit() : undefined;
      if (accessibility && observed === 3) {
        const audit = createRunner({...runnerOptions, outDir:resolve(outDir,'accessibility'), accessibility});
        const control = await audit(plan.journey,{kind:'none'}).catch(() => undefined);
        if (!control || control.finalUrl !== url || guidedEvidence(control,plan).reason !== 'observed' ||
            (pair && !pairEvidence(control,pair).valid)) accessibility = pendingAudit();
      }
      // The page audit has its own prerequisites, so a failed workflow baseline must not block it.
      if (accessibility && accessibility.status !== 'completed') accessibility = await auditUrl(browser, url, scope.origin);
      const modules: Modules = {
        workflow: observed === 3 ? {status:'completed'}
          : /Unsupported or unsafe guided control/.test(failure ?? '') ? {status:'unsupported',reason:'unsupported-or-unsafe-control'}
          : checks.at(-1)?.reason === 'replay-failed' ? {status:'failed',reason:checks.at(-1)?.diagnostic ?? 'replay-failed'}
          : {status:'inconclusive',reason:checks.at(-1)?.diagnostic ?? checks.at(-1)?.reason},
        reliability: !reliability ? {status:'not-requested'}
          : observed !== 3 ? {status:'inconclusive',reason:'workflow-baseline-incomplete'}
          : reliability.status === 'evaluated' ? {status:'completed'}
          : {status:'inconclusive',reason:detail?.eligibilityIssue ?? (reliability.ineligible ? 'no-unique-eligible-target-or-order' : 'comparison-incomplete')},
        accessibility: accessibilityModule(accessibility),
      };
      await writeFile(resolve(outDir,'detection-report.json'),JSON.stringify({findings:[],...report,workflow,accessibility,modules},null,2) + '\n');
      console.log(outDir, workflow);
      if (trace) console.error(trace.saved
        ? 'Private Playwright trace saved in .outoforder/traces under the run name. Keep it local.'
        : 'No trace saved. Check trial eligibility and local write permissions.');
      if (observed !== 3 || reliability?.status === 'inconclusive' || accessibility?.status === 'inconclusive') process.exitCode = 2;
    } finally { await close(browser); }
  });

await program.parseAsync(process.argv);
