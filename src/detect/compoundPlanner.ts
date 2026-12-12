import type { FailureMode, Journey } from '../contracts.js';
import {
  hasPath,
  isValidSchedule,
  type DependencyGraph,
} from './dependencyGraph.js';
import { generateReorderSchedules } from './exploration.js';

/**
 * PROPOSED RESEARCH EXTENSION (not part of the active Member 1 Perturbation contract).
 *
 * Represents a bounded compound perturbation combining a DAG-valid response reorder
 * schedule with a fault injection on one request. Real execution remains pending until
 * Member 1's browser controller supports simultaneous reorder + fault injection.
 */
export interface CompoundPerturbationPlan {
  kind: 'compound-plan';
  reorder: {
    deliveryOrder: number[];
    swaps: Array<[number, number]>;
  };
  failure: {
    requestIndex: number;
    mode: FailureMode;
  };
  feasible: boolean;
  rationale: string;
}

export interface CompoundPlannerOptions {
  /** Hard cap on generated compound plans per journey (default: 10). */
  maxCompoundPlans?: number;
  /** Failure modes to pair with top risk-scored reorder schedules (default: ['500', 'timeout']). */
  failureModes?: readonly FailureMode[];
  randomSeed?: number;
}

/**
 * Validates whether failing `failIndex` is causally compatible with delivering
 * `deliveryOrder` (i.e. `deliveryOrder` is DAG-valid and `failIndex` is not a strict
 * prerequisite of another request in `graph` whose delivery would be impossible if `failIndex` fails).
 */
export function isCompoundPlanFeasible(
  deliveryOrder: readonly number[],
  failIndex: number,
  graph: DependencyGraph,
): { feasible: boolean; rationale: string } {
  if (!isValidSchedule(deliveryOrder, graph)) {
    return {
      feasible: false,
      rationale: 'Reorder schedule violates dependency DAG',
    };
  }
  if (!graph.eventsByIndex.has(failIndex)) {
    return {
      feasible: false,
      rationale: `Failure target index ${failIndex} not present in dependency graph`,
    };
  }

  for (const node of graph.nodes) {
    if (node !== failIndex && hasPath(graph, failIndex, node)) {
      return {
        feasible: false,
        rationale: `Failing prerequisite request ${failIndex} would prevent dependent request ${node} from being issued`,
      };
    }
  }

  return {
    feasible: true,
    rationale: `Valid reorder [${deliveryOrder.join(', ')}] paired with leaf/independent failure on request ${failIndex}`,
  };
}

/**
 * Plans bounded, DAG-feasible compound (reorder + failure) perturbation candidates.
 * Does NOT execute them or modify the existing `Perturbation` union.
 */
export function planCompoundPerturbations(
  journey: Journey,
  graph: DependencyGraph,
  options: CompoundPlannerOptions = {},
): CompoundPerturbationPlan[] {
  const {
    maxCompoundPlans = 10,
    failureModes = ['500', 'timeout'],
    randomSeed = 1337,
  } = options;

  if (maxCompoundPlans <= 0 || graph.timingIssues.length > 0) {
    return [];
  }

  const topReorders = generateReorderSchedules(journey, graph, {
    strategy: 'risk-guided',
    maxReorderPerturbations: Math.min(5, maxCompoundPlans),
    randomSeed,
  });

  const plans: CompoundPerturbationPlan[] = [];
  for (const sched of topReorders) {
    for (const reqIdx of graph.nodes) {
      const check = isCompoundPlanFeasible(sched.deliveryOrder, reqIdx, graph);
      if (!check.feasible) continue;

      for (const mode of failureModes) {
        if (plans.length >= maxCompoundPlans) {
          return plans;
        }
        plans.push({
          kind: 'compound-plan',
          reorder: {
            deliveryOrder: sched.deliveryOrder,
            swaps: sched.swaps,
          },
          failure: {
            requestIndex: reqIdx,
            mode,
          },
          feasible: true,
          rationale: check.rationale,
        });
      }
    }
  }

  return plans;
}
