import { createOwnedNumericDiscoveryPreviewCaptureRunner, type OwnedNumericWitnessRunnerOptions, type OwnedNumericDiscoveryPreviewRun } from "./ownedNumericWitnessRunner.js";
import type { InvestigationRunnerInput } from "../application/investigationRunnerTypes.js";
import type { NumericDiscoveryPreview } from "../application/numericDiscoveryPreview.js";

export interface NumericDiscoveryPreviewRun {
  readonly preview: NumericDiscoveryPreview;
  readonly observation: OwnedNumericDiscoveryPreviewRun | null;
}

/** Explicit application-facing observation route. No default imports, DTO
 * formatter, credential, live callback or native projection conversion. The
 * only input is the original request and trusted existing local source ports.
 * Failure cannot fall back to a preview from caller records or earlier runs. */
export function createNumericDiscoveryPreviewRunner(options: OwnedNumericWitnessRunnerOptions) {
  const owned = createOwnedNumericDiscoveryPreviewCaptureRunner(options);
  return Object.freeze({
    async run(input: InvestigationRunnerInput, originalTask: string): Promise<NumericDiscoveryPreviewRun> {
      try {
        const observation = await owned.run(input, originalTask);
        return Object.freeze({ preview: observation.preview, observation });
      } catch {
        // No partial presentation escapes a failed/rejected/cancelled request.
        // Do not serialize arbitrary exception messages, task or source data.
        owned.revoke();
        return Object.freeze({ preview: Object.freeze({ profile: "numeric_discovery_preview/1", status: "unavailable",
          reason: "request_not_completed", stopReason: "NOT_OBSERVED", authority: "none" } as const), observation: null });
      }
    },
    revoke() { owned.revoke(); },
    isLiveCandidate(value: unknown): boolean { return owned.isLiveCandidate(value); },
  });
}
