import { createHash } from "node:crypto";
import { LegacyInventorySnapshotError } from "../adapters/legacyInventory/legacyInventorySupport.js";
import { InvestigationRunnerError } from "../application/investigationRunnerTypes.js";
import { RequestPurposeError } from "../application/requestPurpose.js";
import type { TaskFileSelection } from "../../ollama/taskFileSelector.js";

import {
  createLegacyTaskFileSelectionProjection,
  createOfflineCompatibilityComparison,
  LegacyProjectionError,
} from "../adapters/index.js";
import {
  ContextProjectionError,
  createContextProjectionService,
} from "../application/index.js";
import type {
  InvestigationId,
  InvestigationOperationRecord,
  InvestigationPurpose,
  InvestigationRequestId,
} from "../contracts/index.js";
import { createLiveContextEngineExecution } from "../facade/liveContextEngineRuntime.js";
import {
  defaultContextComposerExecutionTracker,
} from "./composerExecutionTracker.js";
import {
  assertContextComposerCanonicalInput,
  contextComposerSnapshotsEquivalent,
  contextComposerStableSerialize,
  prepareContextComposerCanonicalInput,
  type ContextComposerV2ExecutionInput,
} from "./composerCanonicalInput.js";
import { validateContextComposerEngineView } from "./composerInvariant.js";
import type {
  ContextComposerEngineFileView,
  ContextComposerEngineMode,
  ContextComposerEngineReasonCode,
  ContextComposerEngineResolution,
  ContextComposerEngineView,
  ContextComposerEvidenceView,
  ContextComposerFindingView,
  ContextComposerInvestigationEventView,
  ContextComposerInvestigationTimelineView,
  ContextComposerCanonicalExecutionInput,
  ContextComposerV2ExecutionResult,
} from "./composerTypes.js";
import { CONTEXT_COMPOSER_MODEL_PLANNER_IDENTIFIER } from "./composerCanonicalInput.js";

function projectionPurpose(purpose: InvestigationPurpose) {
  return purpose === "implementation_context" ? "legacy_selection" : purpose === "clarification" ? "clarification" : "review";
}

const clock = {
  nowIso: () => new Date().toISOString(),
  monotonicMs: () => Math.floor(performance.now()),
};

export type ContextComposerV2Executor = (
  input: ContextComposerCanonicalExecutionInput,
) => Promise<ContextComposerV2ExecutionResult>;

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertDataRecord(value: unknown, allowedFields: readonly string[], requiredFields: readonly string[] = allowedFields): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_composer_runtime_input");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new Error("invalid_composer_runtime_input");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some((key) => typeof key !== "string")) throw new Error("invalid_composer_runtime_input");
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (!allowedFields.includes(key) || descriptor.get || descriptor.set || !("value" in descriptor) || !descriptor.enumerable) {
      throw new Error("invalid_composer_runtime_input");
    }
  }
  if (requiredFields.some((key) => !descriptors[key])) throw new Error("invalid_composer_runtime_input");
  return Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, descriptor.value]));
}

function stableId(prefix: string, values: readonly string[]): string {
  return `${prefix}-${hash(values.join("\0")).slice(0, 32)}`;
}

export type ComposerPhase = "canonical" | "runner" | "engineProjection";

export function deriveContextComposerTraceIdentity(input: ContextComposerCanonicalExecutionInput) {
  assertContextComposerCanonicalInput(input);
  return traceIdentityOfVerifiedInput(input);
}

function traceIdentityOfVerifiedInput(input: ContextComposerCanonicalExecutionInput): Readonly<{
  investigationId: InvestigationId;
  requestId: InvestigationRequestId;
}> {
  const basis = [input.snapshot.id, input.projectId, input.taskFingerprint, input.constraintFingerprint, input.configurationFingerprint];
  return Object.freeze({
    investigationId: stableId("composer-investigation", basis) as InvestigationId,
    requestId: stableId("composer-request", basis) as InvestigationRequestId,
  });
}

function uniqueSorted<T>(values: readonly T[], key: (value: T) => string): T[] {
  return [...new Map(values.map((value) => [key(value), value])).values()]
    .sort((left, right) => key(left).localeCompare(key(right)));
}

async function executePreparedContextComposerV2(
  input: ContextComposerCanonicalExecutionInput,
  runtime?: Pick<ContextComposerV2ExecutionInput,
    "tracker" | "modelPlanner" | "modelPlannerTracker" | "observeModelPlanner" | "signal">,
  readSnapshotFile?: (relativePath: string) => Promise<Buffer>,
  observePhase?: (phase: ComposerPhase, ms: number) => void,
): Promise<ContextComposerV2ExecutionResult> {
  const { executionBasis, explicitTargets, negativeConstraints, snapshot } = input;
  const { budget, timeoutMs } = executionBasis.policy;
  const traceIdentity = traceIdentityOfVerifiedInput(input);
  const abortController = new AbortController();
  const signal = runtime?.signal ? AbortSignal.any([runtime.signal, abortController.signal]) : abortController.signal;
  const started = clock.monotonicMs();
  const execution = (runtime?.tracker ?? defaultContextComposerExecutionTracker).tryTrack({
    abortController,
    start: () => createLiveContextEngineExecution({
      projectRoot: input.projectRoot,
      inventory: input.inventory,
      snapshot,
      negativeConstraints,
      clock,
      abortSignal: signal,
      ...(readSnapshotFile ? { readSnapshotFile } : {}),
      plannerMode: executionBasis.plannerIdentifier === CONTEXT_COMPOSER_MODEL_PLANNER_IDENTIFIER
        ? "model_assisted"
        : "deterministic",
      ...(runtime?.modelPlanner ? { modelPlanner: runtime.modelPlanner } : {}),
      ...(runtime?.modelPlannerTracker ? { modelPlannerTracker: runtime.modelPlannerTracker } : {}),
      ...(runtime?.observeModelPlanner ? { observeModelPlanner: runtime.observeModelPlanner } : {}),
      runnerInput: {
        investigationId: traceIdentity.investigationId,
        snapshot,
        purpose: executionBasis.purpose,
        request: {
          requestId: traceIdentity.requestId,
          projectId: input.projectId,
          task: { normalizedTask: input.normalizedTask },
          snapshot,
          explicitTargets: [...explicitTargets],
          negativeConstraints: [...negativeConstraints],
          budget,
          purpose: executionBasis.purpose,
        },
        questions: [], claims: [], hypotheses: [], entities: [], facts: [], evidence: [], findings: [],
        contradictions: [], knowledgeGaps: [], operationCandidates: [], budget,
        plannerPolicy: executionBasis.plannerPolicy,
        deadlineMonotonicMs: Math.ceil(started + Math.min(timeoutMs, budget.maxWallTimeMs)),
      },
    }),
  });
  if (!execution) throw new Error("v2_capacity_exhausted");

  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    execution.then((value) => ({ status: "completed" as const, value }), (error: unknown) => ({ status: "error" as const, error })),
    new Promise<{ status: "timeout" }>((resolve) => {
      timer = setTimeout(() => {
        abortController.abort();
        resolve({ status: "timeout" });
      }, timeoutMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (settled.status !== "completed") {
    abortController.abort();
    // The Desktop admission operation still owns the source snapshot until the
    // cancelled Runner has released it. Its backend deadline can invalidate it.
    if (settled.status==="timeout"&&runtime?.signal) await execution.catch(() => undefined);
    observePhase?.("runner",clock.monotonicMs()-started);
    if (settled.status === "error") throw settled.error;
    throw new Error("v2_execution_timeout");
  }
  observePhase?.("runner",clock.monotonicMs()-started);
  const projectionStarted=clock.monotonicMs();
  const result = settled.value;
  const projection = createContextProjectionService().project({
    result,
    snapshot,
    purpose: projectionPurpose(executionBasis.purpose),
    explicitTargets,
    negativeConstraints,
  });
  const legacyProjection = createLegacyTaskFileSelectionProjection().project(projection, snapshot, {
    effectiveTaskArea: executionBasis.effectiveTaskArea as Parameters<ReturnType<typeof createLegacyTaskFileSelectionProjection>["project"]>[2]["effectiveTaskArea"],
    requestedTaskType: executionBasis.requestedTaskType,
    negativeConstraints,
  });
  observePhase?.("engineProjection",clock.monotonicMs()-projectionStarted);
  return Object.freeze({ result, projection, legacyProjection, snapshot });
}

export async function executeContextComposerV2(input: ContextComposerV2ExecutionInput): Promise<ContextComposerV2ExecutionResult> {
  const prepared = prepareContextComposerCanonicalInput(input);
  assertContextComposerCanonicalInput(prepared);
  return executePreparedContextComposerV2(prepared, input);
}

const BLOCKING_CODES = new Set([
  "blocking_gap", "blocking_contradiction", "negative_constraint", "secret_file", "generated_target_blocked",
  "unreadable_file", "missing_evidence", "evidence_entity_mismatch", "result_not_safe_to_project", "stop_reason_blocks_projection",
  "canonical_input_mismatch", "repository_changed", "v2_integrity_violation",
]);

function mapReason(value: string | undefined): ContextComposerEngineReasonCode {
  const allowed = new Set<ContextComposerEngineReasonCode>([
    "confirmed_implementation_target", "confirmed_test_target", "confirmed_supporting_context", "explicit_target_eligible",
    "probable_review_only", "blocking_gap", "blocking_contradiction", "negative_constraint", "secret_file",
    "generated_target_blocked", "unreadable_file", "missing_evidence", "evidence_entity_mismatch",
    "result_not_safe_to_project", "stop_reason_blocks_projection", "repository_changed",
  ]);
  return allowed.has(value as ContextComposerEngineReasonCode)
    ? value as ContextComposerEngineReasonCode
    : "v2_not_grounded";
}

function evidenceViews(
  execution: ContextComposerV2ExecutionResult,
  evidenceIds: readonly string[],
  reasonCode: ContextComposerEngineReasonCode,
): ContextComposerEvidenceView[] {
  const facts = new Map(execution.result.facts.map((fact) => [fact.id as string, fact]));
  return execution.result.evidence
    .filter((entry) => evidenceIds.includes(entry.id as string))
    .map((entry): ContextComposerEvidenceView => {
      const fact = entry.factIds.map((id) => facts.get(id as string)).find(Boolean);
      const span = entry.sourceSpans[0];
      return {
        evidenceId: entry.id as string,
        role: entry.role,
        strength: entry.strength,
        predicate: fact?.predicate,
        relationKind: fact?.kind,
        path: span?.path,
        startLine: span?.startLine,
        endLine: span?.endLine,
        reasonCode,
      };
    })
    .sort((left, right) => left.evidenceId.localeCompare(right.evidenceId));
}

function findingViews(
  execution: ContextComposerV2ExecutionResult,
  file: Pick<ContextComposerEngineFileView, "findingIds" | "evidenceIds">,
): ContextComposerFindingView[] {
  const findings = new Map(
    execution.projection.projection.findings.map((finding) => [finding.id as string, finding]),
  );
  const exposedEvidenceIds = new Set(file.evidenceIds);

  return file.findingIds.map((findingId) => {
    const finding = findings.get(findingId);
    if (!finding) {
      throw new Error("invalid_context_composer_finding_reference");
    }

    return {
      findingId,
      type: finding.type,
      statement: finding.statement,
      status: finding.status,
      authorizationHint: finding.authorizationHint,
      limitations: uniqueSorted([...finding.limitations], (value) => value),
      evidenceIds: uniqueSorted(
        finding.evidenceIds
          .map((evidenceId) => evidenceId as string)
          .filter((evidenceId) => exposedEvidenceIds.has(evidenceId)),
        (value) => value,
      ),
    };
  });
}

function operationPaths(record: InvestigationOperationRecord | undefined): string[] {
  if (!record) return [];
  const operation = record.operation;
  if (operation.type === "inspect_git_context") return operation.paths;
  if (
    operation.type === "read_file" ||
    operation.type === "read_range" ||
    operation.type === "parse_file" ||
    operation.type === "inspect_manifest"
  ) {
    return [operation.path];
  }
  return [];
}

function investigationTimelineView(
  execution: ContextComposerV2ExecutionResult,
  files: readonly ContextComposerEngineFileView[],
): ContextComposerInvestigationTimelineView {
  const exposedPaths = new Set(
    files.map((file) => file.path.toLocaleLowerCase("en-US")),
  );
  const exposedFindingIds = new Set(files.flatMap((file) => file.findingIds));
  const exposedEvidenceIds = new Set(files.flatMap((file) => file.evidenceIds));
  const recordsByOperationId = new Map<string, InvestigationOperationRecord[]>();
  for (const record of execution.result.operationRecords) {
    const operationId = record.operation.id as string;
    const records = recordsByOperationId.get(operationId) ?? [];
    records.push(record);
    recordsByOperationId.set(operationId, records);
  }
  const recordOffsets = new Map<string, number>();

  const recordFor = (
    operationId: string | undefined,
    consume: boolean,
  ): InvestigationOperationRecord | undefined => {
    if (!operationId) return undefined;
    const records = recordsByOperationId.get(operationId) ?? [];
    const offset = recordOffsets.get(operationId) ?? 0;
    const record = records[offset];
    if (consume && record) recordOffsets.set(operationId, offset + 1);
    return record;
  };

  const events = execution.result.trace.map((event, index): ContextComposerInvestigationEventView => {
    const operationId = "operationId" in event ? event.operationId as string : undefined;
    const terminalOperationEvent =
      event.type === "operation_completed" || event.type === "operation_budget_rejected";
    const record = recordFor(operationId, terminalOperationEvent);
    if (event.type === "operation_completed") {
      if (
        !record ||
        record.status !== event.status ||
        contextComposerStableSerialize(record.producedEvidenceIds) !==
          contextComposerStableSerialize(event.producedEvidenceIds)
      ) {
        throw new Error("v2_integrity_violation");
      }
    }
    if (event.type === "operation_budget_rejected" && record?.status !== "skipped") {
      throw new Error("v2_integrity_violation");
    }

    const paths = uniqueSorted(
      operationPaths(record)
        .map((path) => path.replaceAll("\\", "/"))
        .filter((path) => exposedPaths.has(path.toLocaleLowerCase("en-US"))),
      (path) => path,
    );
    const rangeOperation = record?.operation.type === "read_range" && paths.length > 0
      ? record.operation
      : null;
    const findingIds = event.type === "question_updated"
      ? event.answerFindingIds
      : event.type === "domain_evaluated"
        ? event.confirmedFindingIds
        : [];
    const evidenceIds = event.type === "gap_evaluated"
      ? event.evidenceIds
      : event.type === "operation_completed"
        ? event.producedEvidenceIds
        : [];
    const operationType = "operationType" in event
      ? event.operationType
      : record?.operation.type ?? null;
    const status = event.type === "question_updated"
      ? event.status
      : event.type === "gap_evaluated"
        ? event.outcome
        : event.type === "atomic_commit" || event.type === "operation_completed"
          ? event.status
          : event.type === "operation_budget_rejected"
            ? record?.status ?? null
          : null;

    return {
      sequence: index + 1,
      type: event.type,
      round: "round" in event ? event.round : null,
      operationId: operationId ?? null,
      operationType,
      operationSource: event.type === "planner_proposal_synthesized" ? event.source : null,
      status,
      previousStatus: event.type === "question_updated" ? event.previousStatus : null,
      stage: event.type === "stop_checked" ? event.stage : null,
      decision: event.type === "stop_checked" ? event.decision : null,
      stopReason: event.type === "stop_checked" ? event.stopReason ?? null : null,
      reasonCode: event.type === "gap_evaluated"
        ? event.reasonCode
        : event.type === "operation_completed" || event.type === "operation_budget_rejected"
          ? record?.error?.code ?? null
          : null,
      paths,
      startLine: rangeOperation?.startLine ?? null,
      endLine: rangeOperation?.endLine ?? null,
      startedAt: event.type === "operation_completed" ? record?.startedAt ?? null : null,
      completedAt: event.type === "operation_completed" ? record?.completedAt ?? null : null,
      durationMs: event.type === "operation_completed" ? record?.actualCost?.wallTimeMs ?? null : null,
      findingIds: uniqueSorted(
        findingIds
          .map((findingId) => findingId as string)
          .filter((findingId) => exposedFindingIds.has(findingId)),
        (findingId) => findingId,
      ),
      evidenceIds: uniqueSorted(
        evidenceIds
          .map((evidenceId) => evidenceId as string)
          .filter((evidenceId) => exposedEvidenceIds.has(evidenceId)),
        (evidenceId) => evidenceId,
      ),
    };
  });
  const coverage = execution.result.coverage;
  return {
    events,
    coverage: {
      criticalQuestionsTotal: coverage.criticalQuestionsTotal,
      criticalQuestionsAnswered: coverage.criticalQuestionsAnswered,
      questionsTotal: coverage.questionsTotal,
      questionsAnswered: coverage.questionsAnswered,
      hypothesesTotal: coverage.hypothesesTotal,
      hypothesesSupported: coverage.hypothesesSupported,
      hypothesesRejected: coverage.hypothesesRejected,
      hypothesesUnresolved: coverage.hypothesesUnresolved,
      filesConsidered: coverage.filesConsidered,
      filesRead: coverage.filesRead,
      filesParsed: coverage.filesParsed,
      relationshipHops: coverage.relationshipHops,
      evidenceIndependentGroups: coverage.evidenceIndependentGroups,
      snapshotTruncated: coverage.snapshotTruncated,
    },
  };
}

function v2Files(execution: ContextComposerV2ExecutionResult): ContextComposerEngineFileView[] {
  const precedence = { reference: 0, supporting: 1, test: 2, target: 3 } as const;
  const files = new Map<string, ContextComposerEngineFileView>();
  for (const decision of execution.projection.decisions
    .filter((entry) => entry.included && entry.path && entry.role)) {
      const reasonCodes = uniqueSorted(decision.reasonCodes.map(mapReason), (value) => value);
      const reasonCode = reasonCodes.find((value) => !BLOCKING_CODES.has(value)) ?? reasonCodes[0] ?? "v2_not_grounded";
      const next: ContextComposerEngineFileView = {
        path: decision.path!,
        role: decision.role!,
        usage: decision.role === "target" || decision.role === "test" ? "inspect-and-edit" : "inspect-only",
        source: "v2",
        reviewRequired: decision.reviewRequired,
        reasonCode,
        reasonCodes,
        findingIds: uniqueSorted(decision.findingIds as string[], (value) => value),
        findings: [],
        evidenceIds: uniqueSorted(decision.evidenceIds as string[], (value) => value),
        evidence: evidenceViews(execution, decision.evidenceIds as string[], reasonCode),
      };
      const key = next.path.toLocaleLowerCase("en-US");
      const existing = files.get(key);
      if (!existing) {
        files.set(key, next);
        continue;
      }
      const role = precedence[next.role] > precedence[existing.role] ? next.role : existing.role;
      const mergedReasonCodes = uniqueSorted([...existing.reasonCodes, ...next.reasonCodes], (value) => value);
      const mergedReason = mergedReasonCodes.find((value) => !BLOCKING_CODES.has(value)) ?? mergedReasonCodes[0] ?? "v2_not_grounded";
      const mergedEvidence = uniqueSorted([...existing.evidence, ...next.evidence], (value) => value.evidenceId);
      files.set(key, {
        path: existing.path,
        role,
        usage: role === "target" || role === "test" ? "inspect-and-edit" : "inspect-only",
        source: "v2",
        reviewRequired: existing.reviewRequired || next.reviewRequired,
        reasonCode: mergedReason,
        reasonCodes: mergedReasonCodes,
        findingIds: uniqueSorted([...existing.findingIds, ...next.findingIds], (value) => value),
        findings: [],
        evidenceIds: uniqueSorted([...existing.evidenceIds, ...next.evidenceIds], (value) => value),
        evidence: mergedEvidence,
      });
  }
  return [...files.values()]
    .map((file) => ({
      ...file,
      findings: findingViews(execution, file),
    }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

function legacyFiles(selection: ContextComposerEngineResolution["selection"]): ContextComposerEngineFileView[] {
  return (selection?.selectedFiles ?? []).map((file) => ({
    path: file.path,
    role: file.usage === "inspect-and-edit" || file.usage === "create-and-edit" ? "target" as const : "reference" as const,
    usage: file.usage === "create-and-edit" ? "inspect-and-edit" as const : file.usage,
    source: "legacy" as const,
    reviewRequired: file.usage !== "inspect-and-edit" && file.usage !== "create-and-edit",
    reasonCode: "legacy_candidate" as const,
    reasonCodes: ["legacy_candidate" as const],
    findingIds: [], findings: [], evidenceIds: [], evidence: [],
  })).sort((left, right) => left.path.localeCompare(right.path));
}

function comparisonView(summary: ReturnType<ReturnType<typeof createOfflineCompatibilityComparison>["compare"]>) {
  return {
    outcome: summary.outcome,
    exactEditablePaths: [...summary.overlap.exactEditablePaths].sort(),
    legacyOnlyEditablePaths: [...summary.overlap.legacyOnlyEditablePaths].sort(),
    v2OnlyEditablePaths: [...summary.overlap.v2OnlyEditablePaths].sort(),
    safeBlockAgreement: summary.safety.safeBlockAgreement,
    explicitTargetDisagreements: summary.explicitTargetDisagreements
      .map((value) => `target-sha256:${hash(value)}`)
      .sort(),
  };
}

function makeView(input: Omit<ContextComposerEngineView, "schemaVersion">): ContextComposerEngineView {
  return validateContextComposerEngineView({ schemaVersion: 1, ...input });
}

export function createLegacyContextComposerEngineResolution(input: {
  mode: ContextComposerEngineMode;
  legacySelection: ContextComposerEngineResolution["selection"];
}): ContextComposerEngineResolution {
  return Object.freeze({
    view: makeView({
      requestedMode: input.mode,
      effectiveSource: "legacy",
      status: "legacy",
      stopReason: null,
      fallbackReason: null,
      files: legacyFiles(input.legacySelection),
      unresolvedQuestions: [], limitations: [], comparison: null,
    }),
    selection: input.legacySelection,
    useLegacySelection: true,
  });
}

function transientFallback(input: {
  mode: ContextComposerEngineMode;
  legacySelection: NonNullable<ContextComposerEngineResolution["selection"]>;
  reason: "v2_execution_timeout" | "v2_capacity_exhausted" | "v2_execution_error";
}): ContextComposerEngineResolution {
  return Object.freeze({
    view: makeView({
      requestedMode: input.mode,
      effectiveSource: "legacy",
      status: "legacy_fallback",
      stopReason: null,
      fallbackReason: input.reason,
      files: legacyFiles(input.legacySelection),
      unresolvedQuestions: [],
      limitations: [input.reason],
      comparison: null,
    }),
    selection: input.legacySelection,
    useLegacySelection: true,
  });
}

function integrityBlock(input: {
  mode: ContextComposerEngineMode;
  reason: "canonical_input_mismatch" | "repository_changed" | "v2_integrity_violation";
  stopReason?: ContextComposerEngineView["stopReason"];
}): ContextComposerEngineResolution {
  return Object.freeze({
    view: makeView({
      requestedMode: input.mode,
      effectiveSource: "v2",
      status: "safety_blocked",
      stopReason: input.stopReason ?? null,
      fallbackReason: null,
      files: [],
      unresolvedQuestions: [],
      limitations: [input.reason],
      comparison: null,
    }),
    selection: null,
    useLegacySelection: false,
  });
}

function assertExecutionBoundToCanonicalInput(
  value: ContextComposerV2ExecutionResult,
  canonical: ContextComposerCanonicalExecutionInput,
): ContextComposerV2ExecutionResult {
  const item = assertDataRecord(value, ["result", "projection", "legacyProjection", "snapshot"]);
  const snapshot = item.snapshot as ContextComposerV2ExecutionResult["snapshot"];
  if (!contextComposerSnapshotsEquivalent(snapshot, canonical.snapshot)) {
    throw new Error("v2_integrity_violation");
  }
  const result = item.result as ContextComposerV2ExecutionResult["result"];
  const projection = createContextProjectionService().project({
    result,
    snapshot: canonical.snapshot,
    purpose: projectionPurpose(canonical.executionBasis.purpose),
    explicitTargets: canonical.explicitTargets,
    negativeConstraints: canonical.negativeConstraints,
  });
  const legacyProjection = createLegacyTaskFileSelectionProjection().project(projection, canonical.snapshot, {
    effectiveTaskArea: canonical.executionBasis.effectiveTaskArea as Parameters<ReturnType<typeof createLegacyTaskFileSelectionProjection>["project"]>[2]["effectiveTaskArea"],
    requestedTaskType: canonical.executionBasis.requestedTaskType,
    negativeConstraints: canonical.negativeConstraints,
  });
  if (
    contextComposerStableSerialize(item.projection) !== contextComposerStableSerialize(projection) ||
    contextComposerStableSerialize(item.legacyProjection) !== contextComposerStableSerialize(legacyProjection)
  ) {
    throw new Error("v2_integrity_violation");
  }
  return Object.freeze({ result, projection, legacyProjection, snapshot: canonical.snapshot });
}

function executionFailureReason(error: unknown): "v2_execution_timeout" | "v2_capacity_exhausted" | "v2_execution_error" {
  if (error instanceof RequestPurposeError && ["request_expired", "request_cancelled"].includes(error.reason)) {
    return "v2_execution_timeout";
  }
  if (error instanceof InvestigationRunnerError && (error.code === "deadline_exceeded" || error.code === "cancelled")) {
    return "v2_execution_timeout";
  }
  if (error instanceof Error && error.message === "v2_execution_timeout") return "v2_execution_timeout";
  if (error instanceof Error && error.message === "v2_capacity_exhausted") return "v2_capacity_exhausted";
  return "v2_execution_error";
}

function isIntegrityFailure(error: unknown): boolean {
  return error instanceof ContextProjectionError || error instanceof LegacyProjectionError ||
    (error instanceof Error && ["canonical_input_mismatch", "v2_integrity_violation", "snapshot_mismatch", "repository_changed"].includes(error.message));
}

/** The comparison contract consumes selection roles and source, not provider diagnostics. */
function selectionForComparison(selection: TaskFileSelection): TaskFileSelection {
  const { selectedFiles, rejectedModelPaths, source, usedFallback, durationMs, notes, effectiveTaskArea, assetMode, diagnostics } = selection;
  return {
    selectedFiles: selectedFiles.map(({ path, kind, usage, reason, confidence }) => ({ path, kind, usage, reason, confidence })),
    rejectedModelPaths, source, usedFallback, durationMs, notes, effectiveTaskArea, assetMode,
    ...(diagnostics && {
      diagnostics: {
        selectorVersion: diagnostics.selectorVersion, safetyProfile: diagnostics.safetyProfile,
        generationMode: diagnostics.generationMode, model: diagnostics.model,
        requestedTaskType: diagnostics.requestedTaskType, effectiveTaskArea: diagnostics.effectiveTaskArea,
        usedFallback: diagnostics.usedFallback,
        ...(diagnostics.selectionSource ? { selectionSource: diagnostics.selectionSource } : {}),
      },
    }),
  };
}

export interface ComposerFailure {
  phase: "snapshot" | "execution" | "projection";
  classification: string;
  checkpoints?: string[];
}

function describeFailure(phase: ComposerFailure["phase"], error: unknown): ComposerFailure {
  const checkpoints = error instanceof Error
    ? [...(error.stack ?? "").matchAll(/\b(composerCanonicalInput|contextComposerEngine|liveRepositoryAdapter|investigationRunner|requestPurpose)\.[cm]?[jt]s:(\d{1,4}):/gu)]
        .slice(0, 4).map(match => match[1] + ":" + match[2])
    : [];
  if (error instanceof LegacyInventorySnapshotError) {
    const issue = error.issues[0];
    const field = issue?.path.replace(/\[\d+\]/gu, "[]");
    if (field && /^(?:inventory\.)?[A-Za-z][A-Za-z.\[\]]{0,80}$/u.test(field) && /^[a-z_]{1,40}$/u.test(issue!.code)) {
      return { phase, classification: "invalid_legacy_inventory:" + field + ":" + issue!.code };
    }
    return { phase, classification: "invalid_legacy_inventory" };
  }
  if (error instanceof RequestPurposeError && /^[a-z_]{1,64}$/u.test(error.reason)) {
    return { phase, classification: "request_purpose_" + error.reason, checkpoints };
  }
  if (error instanceof InvestigationRunnerError) return { phase, classification: "runner_" + error.code, checkpoints };
  if (error instanceof Error && /^(?:v2_execution_timeout|v2_capacity_exhausted|canonical_input_mismatch|v2_integrity_violation)$/u.test(error.message)) {
    return { phase, classification: error.message, ...(checkpoints.length && { checkpoints }) };
  }
  if (error instanceof TypeError) return { phase, classification: "unexpected_type_error" };
  if (error instanceof RangeError) return { phase, classification: "unexpected_range_error" };
  return { phase, classification: phase === "projection" ? "projection_contract_failed" : "unexpected_engine_error" };
}

function executionReview(mode: ContextComposerEngineMode, error: unknown): ContextComposerEngineResolution {
  const reason = executionFailureReason(error);
  return Object.freeze({ view: makeView({
    requestedMode: mode, effectiveSource: "v2", status: "v2_review_required",
    stopReason: reason === "v2_execution_timeout" ? "time_budget_exhausted" : "internal_error",
    fallbackReason: null, files: [], unresolvedQuestions: [], limitations: [reason], comparison: null,
  }), selection: null, useLegacySelection: false });
}

function confirmedReadReferences(execution: ContextComposerV2ExecutionResult, exactPaths: ReadonlySet<string>) {
  const references = new Map<string, ContextComposerEngineFileView>();
  const reason = "v2_not_grounded";
  const files = new Map(execution.snapshot.files.map(file => [file.normalizedPath, file]));
  for (const record of execution.result.operationRecords) {
    if (record.status !== "completed" || record.operation.type !== "read_file" || !exactPaths.has(record.operation.path)) continue;
    const file = files.get(record.operation.path);
    if (!file?.readable || file.generated || file.secretRisk !== "none" ||
        record.actualCost?.fileReads !== 1 || record.actualCost?.fileBytes !== file.sizeBytes) continue;
    const evidence = evidenceViews(execution, record.producedEvidenceIds, reason)
      .filter(item => item.path === file.normalizedPath);
    references.set(file.normalizedPath, {
      path: file.normalizedPath, role: "reference", usage: "inspect-only", source: "v2",
      reasonCode: reason, reasonCodes: [reason], reviewRequired: true,
      findingIds: [], findings: [], evidenceIds: evidence.map(item => item.evidenceId), evidence,
    });
  }
  return [...references.values()];
}

export async function resolveContextComposerEngine(input: {
  mode: ContextComposerEngineMode;
  executionInput: ContextComposerV2ExecutionInput;
  legacySelection: NonNullable<ContextComposerEngineResolution["selection"]>;
  executor?: ContextComposerV2Executor;
  readSnapshotFile?: (relativePath: string) => Promise<Buffer>;
  noAutomaticFallback?: boolean;
  observeFailure?: (failure: ComposerFailure) => void;
  observePhase?: (phase: ComposerPhase, ms: number) => void;
}): Promise<ContextComposerEngineResolution> {
  if (input.mode === "legacy") return createLegacyContextComposerEngineResolution({ mode: input.mode, legacySelection: input.legacySelection });
  let canonical: ContextComposerCanonicalExecutionInput;
  const canonicalStarted=clock.monotonicMs();
  try {
    canonical = prepareContextComposerCanonicalInput(input.executionInput);
    assertContextComposerCanonicalInput(canonical);
  } catch (error) {
    input.observeFailure?.(describeFailure("snapshot", error));
    return integrityBlock({ mode: input.mode, reason: "canonical_input_mismatch" });
  } finally {
    input.observePhase?.("canonical",clock.monotonicMs()-canonicalStarted);
  }
  let rawExecution: ContextComposerV2ExecutionResult;
  try {
    rawExecution = await (input.executor
      ? input.executor(canonical)
      : executePreparedContextComposerV2(canonical, input.executionInput, input.readSnapshotFile, input.observePhase));
  } catch (error) {
    input.observeFailure?.(describeFailure("execution", error));
    if (isIntegrityFailure(error)) {
      const reason = error instanceof Error && error.message === "canonical_input_mismatch"
        ? "canonical_input_mismatch" as const
        : "v2_integrity_violation" as const;
      return integrityBlock({ mode: input.mode, reason });
    }
    if (input.noAutomaticFallback) return executionReview(input.mode, error);
    return transientFallback({ mode: input.mode, legacySelection: input.legacySelection, reason: executionFailureReason(error) });
  }
  let execution: ContextComposerV2ExecutionResult;
  try {
    execution = assertExecutionBoundToCanonicalInput(rawExecution, canonical);
  } catch (error) {
    input.observeFailure?.(describeFailure("projection", error));
    return integrityBlock({ mode: input.mode, reason: "v2_integrity_violation" });
  }
  try {
    const summary = createOfflineCompatibilityComparison().compare({
    legacySelection: input.readSnapshotFile ? selectionForComparison(input.legacySelection) : input.legacySelection,
    v2Projection: execution.projection,
    snapshot: canonical.snapshot,
    negativeConstraints: canonical.negativeConstraints,
    explicitTargets: canonical.explicitTargets,
  });
    const acceptedPaths = new Set(canonical.explicitTargets.flatMap(target => target.kind === "path" ? [target.path] : []));
    const permitted = (path: string) => !input.noAutomaticFallback || acceptedPaths.has(path);
    const files = v2Files(execution).filter(file => file.usage !== "inspect-and-edit" || permitted(file.path));
    const selection = { ...execution.legacyProjection.selection,
      selectedFiles: execution.legacyProjection.selection.selectedFiles.filter(file =>
        file.usage !== "inspect-and-edit" && file.usage !== "create-and-edit" || permitted(file.path)),
    };
    const unresolvedQuestions = execution.result.questions
    .filter((question) => question.status !== "answered")
    .map((question) => ({ category: question.category, status: question.status }));
    const intrinsicSafetyBlocked = execution.result.stop.reason === "safety_blocked" ||
    execution.result.stop.reason === "contradictory_evidence" ||
    execution.result.stop.reason === "repository_changed" ||
    summary.safety.v2NegativeConstraintViolations.length > 0 ||
    summary.safety.v2RepositorySafetyViolations.length > 0 ||
    execution.result.knowledgeGaps.some((gap) => gap.status === "open" && gap.category === "safety_restricted" && gap.blocks.some((block) => block === "projection" || block === "authorization")) ||
    execution.result.contradictions.some((item) => item.status === "open" && item.severity === "blocking");
    const editable = files.filter((file) => (file.role === "target" || file.role === "test") && !file.reviewRequired && !file.reasonCodes.some((code) => BLOCKING_CODES.has(code)));
    const ready = execution.result.safeToProject && execution.result.stop.safeToProject &&
    execution.result.stop.reason === "sufficient_evidence" && execution.projection.source.safeToProject && editable.length > 0;
    const comparison = comparisonView(summary);
    const legacyUnsafe = summary.safety.legacyNegativeConstraintViolations.length > 0 ||
      summary.safety.legacyRepositorySafetyViolations.length > 0;
    const safetyBlocked = intrinsicSafetyBlocked || (!input.noAutomaticFallback && !ready && legacyUnsafe);
    const references = input.noAutomaticFallback &&
        !["repository_changed", "safety_blocked"].includes(execution.result.stop.reason) &&
        summary.safety.v2NegativeConstraintViolations.length === 0 && summary.safety.v2RepositorySafetyViolations.length === 0 &&
        !execution.result.knowledgeGaps.some(gap => gap.status === "open" && gap.category === "safety_restricted")
      ? confirmedReadReferences(execution, acceptedPaths) : [];

    if (input.mode === "shadow_compare" && !input.noAutomaticFallback) {
    const status = safetyBlocked || legacyUnsafe ? "safety_blocked" : ready ? "v2_ready" : "v2_review_required";
    return Object.freeze({
      view: makeView({ requestedMode: input.mode, effectiveSource: "legacy", status, stopReason: execution.result.stop.reason,
        fallbackReason: null, files, unresolvedQuestions, limitations: [], comparison,
        timeline: investigationTimelineView(execution, files) }),
      selection: input.legacySelection,
      useLegacySelection: true,
    });
  }
    if (safetyBlocked) {
    const limitation: ContextComposerEngineReasonCode = execution.result.stop.reason === "repository_changed"
      ? "repository_changed"
      : execution.result.stop.reason === "contradictory_evidence" ? "blocking_contradiction" : "blocking_gap";
    return Object.freeze({
      view: makeView({ requestedMode: input.mode, effectiveSource: "v2", status: "safety_blocked", stopReason: execution.result.stop.reason,
        fallbackReason: null, files: references, unresolvedQuestions, limitations: [limitation], comparison,
        timeline: investigationTimelineView(execution, references) }),
      selection: null,
      useLegacySelection: false,
    });
  }
    if (ready) {
    return Object.freeze({
      view: makeView({ requestedMode: input.mode, effectiveSource: "v2", status: "v2_ready", stopReason: execution.result.stop.reason,
        fallbackReason: null, files, unresolvedQuestions, limitations: [], comparison,
        timeline: investigationTimelineView(execution, files) }),
      selection,
      useLegacySelection: false,
    });
  }
    if (files.length > 0) {
    return Object.freeze({
      view: makeView({ requestedMode: input.mode, effectiveSource: "v2", status: "v2_review_required", stopReason: execution.result.stop.reason,
        fallbackReason: null, files, unresolvedQuestions, limitations: ["v2_not_grounded"], comparison,
        timeline: investigationTimelineView(execution, files) }),
      selection,
      useLegacySelection: false,
    });
  }
    return Object.freeze({
      view: makeView({ requestedMode: input.mode, effectiveSource: "v2", status: "v2_review_required", stopReason: execution.result.stop.reason,
      fallbackReason: null, files: references, unresolvedQuestions,
        limitations: ["v2_not_grounded"], comparison,
      timeline: investigationTimelineView(execution, references) }),
      selection: null,
      useLegacySelection: false,
    });
  } catch (error) {
    input.observeFailure?.(describeFailure("projection", error));
    return integrityBlock({ mode: input.mode, reason: "v2_integrity_violation" });
  }
}
