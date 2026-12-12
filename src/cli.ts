import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ExploreResult, InputOutputBinding } from './contracts.js';
import { runDetectionEngine } from './detect/engine.js';
import { createBehavioralExecutor } from './mocks/behavioralExecutor.js';

interface CliArgs {
  mode: 'buggy' | 'fixed';
  stretch: boolean;
  explorePath: string;
  outputPath: string;
}

function parseArgs(argv: string[]): CliArgs {
  let mode: 'buggy' | 'fixed' = 'buggy';
  let stretch = false;
  let explorePath = resolve(process.cwd(), 'samples', 'explore.json');
  let outputPath = resolve(process.cwd(), 'runs', 'findings.json');

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mode' && argv[i + 1]) {
      const val = argv[i + 1];
      if (val === 'buggy' || val === 'fixed') {
        mode = val;
      }
      i += 1;
    } else if (arg === '--stretch') {
      stretch = true;
    } else if (arg === '--explore' && argv[i + 1]) {
      explorePath = resolve(process.cwd(), argv[i + 1] ?? '');
      i += 1;
    } else if (arg === '--out' && argv[i + 1]) {
      outputPath = resolve(process.cwd(), argv[i + 1] ?? '');
      i += 1;
    }
  }

  return { mode, stretch, explorePath, outputPath };
}

const DEMO_SEARCH_BINDING: InputOutputBinding = {
  id: 'demo-shop-search-results',
  description: 'Binds #search input query to rendered apiState.query in demo shop',
  appliesTo: (j) => j.steps.some((s) => s.selector === '#search'),
  extractRenderedValue: (run) =>
    typeof run.apiState['query'] === 'string' ? run.apiState['query'] : undefined,
};

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const explore = JSON.parse(readFileSync(args.explorePath, 'utf8')) as ExploreResult;
  const executor = createBehavioralExecutor({
    mode: args.mode,
    enableStretchBugs: args.stretch,
    injectNoise: true,
    isolationStatus: 'isolated',
  });

  const report = await runDetectionEngine(explore, executor, {
    includeStretch: args.stretch,
    outputPath: args.outputPath,
    safetyPolicy: {
      allowMutations: true,
      environment: 'mock-synthetic',
      isolationVerified: true,
    },
    inputOutputBindings: [DEMO_SEARCH_BINDING],
  });

  console.log(
    JSON.stringify(
      {
        mode: args.mode,
        stretch: args.stretch,
        outputPath: args.outputPath,
        stats: report.stats,
        budgetReport: report.budgetReport,
        explorationTelemetry: report.explorationTelemetry,
        confirmedFindings: report.confirmedFindings.map((f) => ({
          id: f.id,
          verdict: f.verdict,
          type: f.type,
          reproductions: f.reproductions,
          failingOrder: f.failingOrder,
          violatedInvariants: f.violatedInvariants,
          summary: f.summary,
        })),
        suspectedFindings: report.suspectedFindings.map((f) => ({
          id: f.id,
          verdict: f.verdict,
          type: f.type,
          reproductions: f.reproductions,
          summary: f.summary,
        })),
        flakyFindings: report.flakyFindings,
        inconclusiveExperiments: report.inconclusiveExperiments,
        skippedUnsafeExperiments: report.skippedUnsafeExperiments,
      },
      null,
      2,
    ),
  );
}

void main();
