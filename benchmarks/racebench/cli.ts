import type { ExplorationStrategy } from '../../src/contracts.js';
import { runRaceBench } from './runner.js';
import { createRaceBenchScenarios } from './scenarios.js';
import type { BenchmarkTrack } from './types.js';

interface BenchCliArgs {
  tracks: BenchmarkTrack[];
  strategies: ExplorationStrategy[];
  seeds: number[];
  maxReorderExperiments: number;
  maxTotalExperiments: number;
}

function parseBenchArgs(argv: string[]): BenchCliArgs {
  let tracks: BenchmarkTrack[] = ['invariant-assisted', 'unassisted-black-box'];
  let strategies: ExplorationStrategy[] = ['random', 'pairwise', 'risk-guided', 'adaptive'];
  let seeds = [1337, 2025, 9001];
  let maxReorderExperiments = 6;
  let maxTotalExperiments = 120;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--track' && argv[i + 1]) {
      const val = argv[i + 1] as BenchmarkTrack;
      tracks = [val];
      i += 1;
    } else if (arg === '--strategy' && argv[i + 1]) {
      const val = argv[i + 1] as ExplorationStrategy;
      strategies = [val];
      i += 1;
    } else if (arg === '--seed' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1] ?? '1337', 10);
      if (Number.isFinite(parsed)) seeds = [parsed];
      i += 1;
    } else if (arg === '--max-reorders' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1] ?? '6', 10);
      if (Number.isFinite(parsed) && parsed > 0) maxReorderExperiments = parsed;
      i += 1;
    } else if (arg === '--max-total' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1] ?? '120', 10);
      if (Number.isFinite(parsed) && parsed > 0) maxTotalExperiments = parsed;
      i += 1;
    }
  }

  return { tracks, strategies, seeds, maxReorderExperiments, maxTotalExperiments };
}

async function main(): Promise<void> {
  const args = parseBenchArgs(process.argv.slice(2));
  const scenarios = createRaceBenchScenarios();
  const summaries = [];

  for (const track of args.tracks) {
    for (const strategy of args.strategies) {
      const runSeeds = strategy === 'random' ? args.seeds : [args.seeds[0] ?? 1337];
      for (const seed of runSeeds) {
        const report = await runRaceBench(scenarios, {
          track,
          strategy,
          seed,
          budget: {
            maxReorderExperiments: args.maxReorderExperiments,
            maxTotalExperiments: args.maxTotalExperiments,
          },
        });
        summaries.push({
          track: report.track,
          strategy: report.strategy,
          seed: report.seed,
          maxReorderExperiments: args.maxReorderExperiments,
          maxTotalExperiments: args.maxTotalExperiments,
          metrics: report.metrics,
          missedOrUnexpected: report.scenarios
            .filter(
              (s) =>
                s.bucket === 'FN' ||
                s.bucket === 'FP' ||
                s.bucket === 'INCONCLUSIVE_UNEXPECTED',
            )
            .map((s) => ({
              id: s.scenarioId,
              bucket: s.bucket,
              confirmed: s.confirmedFindings,
              suspected: s.suspectedFindings,
              inconclusive: s.inconclusiveExperiments,
            })),
        });
      }
    }
  }

  console.log(JSON.stringify({ totalScenarios: scenarios.length, results: summaries }, null, 2));
}

void main();
