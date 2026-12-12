import type { ExecutionMetadata, Perturbation } from '../contracts.js';

/** Journey-local scheduling state. Confirmations and minimization have their own budgets. */
export class FailureCutoff {
  private previousInfrastructure: string | undefined;
  private previousMissing = new Set<string>();
  private blockedIdentities = new Set<string>();
  private journeyBlocked = false;

  public skips(requiredKeys: readonly (string | undefined)[]): boolean {
    return this.journeyBlocked || requiredKeys.some((key) => key !== undefined && this.blockedIdentities.has(key));
  }

  public record(perturbation: Perturbation, execution?: ExecutionMetadata, acknowledgedTimeout = false): void {
    const infrastructure = acknowledgedTimeout ? 'timeout' : this.infrastructureCause(execution);
    if (infrastructure !== undefined && this.previousInfrastructure === infrastructure) {
      this.journeyBlocked = true;
    }
    this.previousInfrastructure = infrastructure;

    const missing = new Set<string>();
    if (perturbation.kind === 'reorder' && execution?.status === 'ok' &&
        execution.replayCompleted && !execution.perturbationApplied && !execution.cancelled && !execution.timedOut) {
      for (const [position, index] of perturbation.deliveryOrder.entries()) {
        const key = perturbation.deliveryIdentities?.[position];
        // The existing runner emits structured request slots in missingRequests.
        if (key !== undefined && execution.missingRequests?.includes(`request#${index}`)) {
          missing.add(key);
          if (this.previousMissing.has(key)) this.blockedIdentities.add(key);
        }
      }
    }
    this.previousMissing = missing;
  }

  private infrastructureCause(execution?: ExecutionMetadata): string | undefined {
    if (!execution || execution.cancelled || execution.cleanupAcknowledged === false) return undefined;
    const { status, failureCode } = execution;
    if (status === 'timeout' || execution.timedOut) {
      return execution.cleanupAcknowledged === true ? 'timeout' : undefined;
    }
    if (status === 'infrastructure-crash' || (status === 'replay-failed' && failureCode)) {
      return failureCode ? `${status}:${failureCode}` : status;
    }
    return undefined;
  }
}
