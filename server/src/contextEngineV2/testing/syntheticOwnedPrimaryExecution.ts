import { performance } from "node:perf_hooks";
import { isProxy } from "node:util/types";
import { createProductionInvestigationRunner } from "../assembly/productionInvestigationRunner.js";
import { createManifestFactExtractor } from "../adapters/extraction/manifestFactExtractor.js";
import { InvestigationRunnerError } from "../application/investigationRunnerTypes.js";
import type { InvestigationRunnerInput, InvestigationRunnerResult } from "../application/investigationRunnerTypes.js";
import type { InvestigationId, InvestigationRequestId } from "../contracts/ids.js";
import type { ClockPort } from "../ports/clockPort.js";
import type { FactExtractorPort } from "../ports/factExtractorPort.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { boundaryRecord, boundaryHash, PrimaryBoundaryError } from "../validation/realWorld/primaryBoundaryData.js";
import { inspectPrimaryPolicySource, verifiedPrimaryBudgetIdentity } from "../validation/realWorld/primaryBoundaryPolicy.js";
import {
  PRIMARY_BOUNDARY_PROFILE, createPrimaryReadOnlyBoundary, createSyntheticPrimarySource,
  authorizeSyntheticPrimarySource, createRestrictedPrimaryCapabilities, assertSyntheticSourceReadAdmission,
} from "../validation/realWorld/primaryReadOnlyBoundary.js";
import { createSyntheticCanonicalSourceBinding, SyntheticCanonicalBindingError } from "./syntheticCanonicalSourceBinding.js";

export const OWNED_SYNTHETIC_EXECUTION_PROFILE = "rw02-s4-c-owned-synthetic-only" as const;
const EXTRACTORS = ["typescript-javascript-fact-extractor", "package-manifest-fact-extractor"] as const;
const TYPES = ["search_paths", "search_text", "search_symbols", "read_file", "read_range", "parse_file",
  "inspect_manifest", "follow_relationship", "evaluate_absence", "inspect_git_context"] as const;
const STATUSES = ["proposed", "scheduled", "running", "completed", "failed", "skipped", "blocked", "deduplicated"] as const;
const STOPS = ["sufficient_evidence", "clarification_required", "no_grounded_lead", "no_productive_continuation", "contradictory_evidence", "operation_budget_exhausted",
  "file_budget_exhausted", "byte_budget_exhausted", "time_budget_exhausted", "planner_round_budget_exhausted", "repository_snapshot_truncated",
  "repository_changed", "safety_blocked", "internal_error"] as const;
const COSTS = ["operations", "fileReads", "fileBytes", "parsedFiles", "relationshipHops", "plannerRounds", "wallTimeMs"] as const;

export class SyntheticOwnedExecutionError extends Error {
  constructor(readonly code: "admission_rejected" | "session_unavailable" | "session_expired" | "result_identity_invalid") {
    super(code); this.name = "SyntheticOwnedExecutionError";
  }
}
function fail(code: SyntheticOwnedExecutionError["code"] = "admission_rejected"): never { throw new SyntheticOwnedExecutionError(code); }
function safeFailureCode(error: unknown): string {
  if (error instanceof InvestigationRunnerError || error instanceof SyntheticOwnedExecutionError ||
      error instanceof SyntheticCanonicalBindingError || error instanceof PrimaryBoundaryError) return error.code;
  // Fixed genuine bootstrap/assembly codes only; never copy exception text/getters.
  if (error && typeof error === "object" && !isProxy(error)) {
    const code = Object.getOwnPropertyDescriptor(error, "code");
    if (code && "value" in code && ["parser_admission_evidence_invalid", "parser_session_custody_invalid",
      "parser_session_revoked", "parser_session_expired", "investigation_assembly_dependency_invalid"].includes(code.value)) return code.value;
  }
  return "owned_execution_failed";
}
function numeric<T extends string>(value: Record<T, number>, keys: readonly T[]): Readonly<Record<T, number>> {
  const result = {} as Record<T, number>;
  for (const key of keys) {
    if (!Number.isSafeInteger(value[key]) || value[key] < 0) fail("result_identity_invalid");
    result[key] = value[key];
  }
  return Object.freeze(result);
}
function observations(result: InvestigationRunnerResult) {
  // Counts/closed codes only, never operation paths, queries, errors, facts or text.
  const operations = result.operationRecords.map((record) => {
    if (!TYPES.includes(record.operation.type) || !STATUSES.includes(record.status)) fail("result_identity_invalid");
    return Object.freeze({ type: record.operation.type, status: record.status,
      actualCost: record.actualCost === undefined ? null : numeric(record.actualCost, COSTS) });
  });
  return Object.freeze({ basis: "settled_runner_records_not_system_call_monitoring" as const,
    operations: Object.freeze(operations), budgetUsage: numeric(result.budgetState.usage, COSTS),
    factCount: result.facts.length, entityCount: result.entities.length, evidenceCount: result.evidence.length,
    filesRead: result.coverage.filesRead, filesParsed: result.coverage.filesParsed,
    factsByExtractor: Object.freeze(EXTRACTORS.map((id) => Object.freeze({ id,
      facts: result.facts.filter((fact) => fact.provenance.extractorId === id).length }))),
    exactExtractorCallCounts: null });
}
export interface SyntheticOwnedExecutionReceipt {
  readonly profileId: typeof OWNED_SYNTHETIC_EXECUTION_PROFILE;
  readonly technicalStatus: "runner_returned" | "runner_returned_with_failures" | "failed" | "cancelled" | "deadline_exceeded";
  readonly failureStage: string | null;
  readonly failureCode: string | null;
  readonly engineInvoked: boolean;
  readonly primaryInvoked: false;
  readonly runnerPromiseSettled: boolean;
  readonly runnerResult: Readonly<{ phase: "stopped"; stopReason: InvestigationRunnerResult["stop"]["reason"]; safeToProject: boolean }> | null;
  readonly observations: ReturnType<typeof observations> | null;
  readonly constructedExtractors: readonly string[];
  readonly identity: Readonly<{ sourceDigest: string; sourceSnapshotId: string; canonicalSnapshotId: string;
    canonicalStateDigest: string; configurationFingerprint: string; policySourceDigest: string; mappedFileCount: number;
    taskDigest: string; negativeConstraintCount: number; explicitTargetCount: number }>;
  readonly elapsedMs: number;
  readonly timeoutMs: number;
  readonly publicB1Code: "production_adapter_not_connected";
  readonly executionAuthority: "none";
  readonly runnablePermitIssued: false;
  readonly metadataIsByteSeal: false;
  readonly semanticVerdict: null;
  readonly fullProductionParity: false;
  readonly benchmarkReady: false;
  readonly limitations: readonly string[];
}
export interface SyntheticOwnedExecutionSession {
  attempt(this: SyntheticOwnedExecutionSession): Promise<Readonly<SyntheticOwnedExecutionReceipt>>;
  cancel(this: SyntheticOwnedExecutionSession): void;
  close(this: SyntheticOwnedExecutionSession): void;
}

/**
 * TRUSTED TEST CODE ONLY. Importing this module performs no admission/execution.
 * A future invocation requires separate human runtime authorization AND a bounded
 * child process. No boolean, CLI guard or synthetic evidence digest proves that grant.
 * Only audited policy DATA is accepted. Task, inert files, authorizations, S2 issuer,
 * witness, ports, clocks and executor are created here; none can be injected.
 * This is not exported from any product API and never issues a Primary permit.
 */
export function createSyntheticOwnedPrimaryExecution(raw: unknown): Readonly<SyntheticOwnedExecutionSession> {
  if (!raw || typeof raw !== "object" || isProxy(raw)) fail();
  const input = boundaryRecord(raw, ["profileId", "productionPolicySource"]);
  if (input.profileId !== OWNED_SYNTHETIC_EXECUTION_PROFILE) fail();
  const policy = inspectPrimaryPolicySource(input.productionPolicySource), verified = verifiedPrimaryBudgetIdentity(policy);
  const executionBasis = createContextEngineShadowExecutionBasis({ policy: DEFAULT_TASK_PACK_PRIMARY_POLICY,
    requestedTaskType: "general", effectiveTaskArea: "backend", plannerMode: "deterministic" });
  if (executionBasis.policy.timeoutMs !== verified.timeoutMs || executionBasis.policy.maxHistoryRecords !== verified.maxHistoryRecords ||
      Object.keys(executionBasis.policy.budget).length !== Object.keys(verified.budget).length ||
      Object.entries(executionBasis.policy.budget).some(([key, value]) => verified.budget[key] !== value)) fail();
  const clock: ClockPort = Object.freeze({ nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) });
  const expiresAt = clock.monotonicMs() + verified.timeoutMs;
  const source = createSyntheticPrimarySource({ kind: "synthetic_in_memory", files: [
    { path: "src/greeting.ts", content: 'export function greeting() { return "hello"; }\n' },
    { path: "src/protected.ts", content: "export const protectedValue = 1;\n" },
    { path: "package.json", content: '{"name":"inert-greeting-fixture","private":true,"type":"module"}\n' },
  ] });
  const authorization = authorizeSyntheticPrimarySource({ source, sourceDigest: source.sourceDigest,
    scope: "synthetic_boundary_only", approved: true, evidenceDigest: boundaryHash("owned bounded mechanical fixture; not a human execution grant") });
  const capabilities = createRestrictedPrimaryCapabilities({ source, authorization });
  const boundary = createPrimaryReadOnlyBoundary();
  const request = Object.freeze({ profileId: PRIMARY_BOUNDARY_PROFILE, source, sourceDigest: source.sourceDigest,
    authorization, capabilities, policy, plannerMode: "deterministic" as const });
  const admission = boundary.requestSourceReadPermit(request);
  if (admission.status !== "source_read_permitted" || admission.productionPolicy !== verified) fail();
  const authority = { boundary, permit: admission.permit, sourceDigest: source.sourceDigest };
  const binding = createSyntheticCanonicalSourceBinding(authority);
  let owned: { binding: typeof binding; prepared: ReturnType<typeof binding.prepare>;
    view: ReturnType<typeof binding.createRepositoryView>; authenticate(): void } | undefined;
  try {
    // Original mechanical task: no supplied owner hints, explicit edit targets or seeds.
    const prepared = binding.prepare({ normalizedTask: "Inspect how the greeting is implemented. Do not inspect src/protected.ts.",
      clarificationBasis: [], structuredTargets: [], protectedScopes: ["src/protected.ts"],
      createdAt: clock.nowIso(), executionBasis });
    function authenticate() {
      assertSyntheticSourceReadAdmission({ boundary, permit: admission.permit, request });
      binding.verify({ ...authority, ...prepared }); // Genuine S2 issuer and complete byte/mapping seal.
      const blocked = boundary.requestPrimaryExecutionPermit(request);
      if (blocked.code !== "production_adapter_not_connected" || blocked.permit !== null || blocked.engineInvoked) fail();
    }
    authenticate();
    owned = { binding, prepared, view: binding.createRepositoryView(prepared), authenticate };
  } catch { binding.close(); fail(); }
  // Safe immutable receipt basis; not an executable token or exposed canonical object.
  const identity = (() => {
    if (!owned) fail();
    const { canonical, witness } = owned.prepared;
    return Object.freeze({ sourceDigest: witness.sourceDigest, sourceSnapshotId: witness.sourceSnapshotId,
      canonicalSnapshotId: witness.canonicalSnapshotId, canonicalStateDigest: witness.canonicalStateDigest,
      configurationFingerprint: canonical.configurationFingerprint, policySourceDigest: policy.sourceDigest,
      mappedFileCount: witness.files.length, taskDigest: boundaryHash(canonical.normalizedTask),
      negativeConstraintCount: canonical.negativeConstraints.length, explicitTargetCount: canonical.explicitTargets.length });
  })();
  let state: "ready" | "running" | "closed" = "ready";
  let cancellationReason: "cancelled" | "deadline_exceeded" | null = null;
  const abort = new AbortController();
  function clean() { owned?.view.cancel(); owned?.binding.close(); owned = undefined; state = "closed"; }
  function cancel(reason: "cancelled" | "deadline_exceeded") {
    cancellationReason ??= reason; abort.abort(); owned?.view.cancel();
    if (state === "ready") clean(); // Running attempts settle their actual promise first.
  }
  function active() {
    if (clock.monotonicMs() >= expiresAt) cancel("deadline_exceeded");
    if (cancellationReason) throw new SyntheticOwnedExecutionError("session_unavailable");
  }
  function receiver(value: unknown, count: number) { if (value !== session || count !== 0) fail(); }
  const session = Object.freeze<SyntheticOwnedExecutionSession>({
    async attempt(this: SyntheticOwnedExecutionSession) {
      receiver(this, arguments.length);
      if (state !== "ready" || !owned) fail("session_unavailable");
      if (clock.monotonicMs() >= expiresAt) { clean(); fail("session_expired"); }
      const custody = owned, canonical = custody.prepared.canonical;
      state = "running"; // Consume the one-shot, receiver-bound session BEFORE any await/bootstrap.
      const started = clock.monotonicMs();
      let stage = "custody_admission", failureStage: string | null = null, failureCode: string | null = null;
      let technicalStatus: SyntheticOwnedExecutionReceipt["technicalStatus"] = "failed";
      let engineInvoked = false, runnerPromiseSettled = false;
      let runnerResult: SyntheticOwnedExecutionReceipt["runnerResult"] = null;
      let observed: ReturnType<typeof observations> | null = null;
      let extractors: FactExtractorPort[] | undefined, runner: ReturnType<typeof createProductionInvestigationRunner> | undefined;
      const constructed: string[] = [];
      const timer = setTimeout(() => cancel("deadline_exceeded"), Math.max(1, expiresAt - clock.monotonicMs()));
      try {
        active(); custody.authenticate();
        stage = "trusted_dependency_bootstrap";
        const { createTypeScriptJavaScriptFactExtractor } = await import("../adapters/extraction/typescriptJavaScriptFactExtractor.js");
        active(); custody.authenticate();
        stage = "typescript_extractor_construction";
        const typescriptExtractor = createTypeScriptJavaScriptFactExtractor(clock);
        if (typescriptExtractor.id !== EXTRACTORS[0] || typescriptExtractor.version !== "1") fail();
        extractors = [typescriptExtractor]; constructed.push(EXTRACTORS[0]);
        active();
        stage = "manifest_extractor_construction";
        const manifestExtractor = createManifestFactExtractor(clock);
        if (manifestExtractor.id !== EXTRACTORS[1] || manifestExtractor.version !== "1") fail();
        extractors.push(manifestExtractor); constructed.push(EXTRACTORS[1]);
        active();
        stage = "runner_construction";
        runner = createProductionInvestigationRunner({ clock,
          cancellation: Object.freeze({ isCancellationRequested: () => {
            if (clock.monotonicMs() >= expiresAt) cancel("deadline_exceeded");
            return cancellationReason !== null;
          } }),
          repositoryReader: custody.view.reader, repositorySearch: custody.view.search, extractors, plannerSignal: abort.signal });
        const runnerInput: InvestigationRunnerInput = {
          investigationId: `primary-investigation-${boundaryHash([canonical.snapshot.id, canonical.taskFingerprint,
            canonical.clarificationFingerprint, canonical.configurationFingerprint].join("\0")).slice(7, 39)}` as InvestigationId,
          snapshot: canonical.snapshot, purpose: "implementation_context",
          request: { requestId: `primary-request-${boundaryHash([canonical.projectId, canonical.taskFingerprint,
            canonical.clarificationFingerprint, canonical.configurationFingerprint].join("\0")).slice(7, 39)}` as InvestigationRequestId,
            projectId: canonical.projectId, task: { normalizedTask: canonical.normalizedTask }, snapshot: canonical.snapshot,
            explicitTargets: canonical.explicitTargets, negativeConstraints: canonical.negativeConstraints,
            budget: canonical.executionBasis.policy.budget, purpose: "implementation_context" },
          questions: [], claims: [], hypotheses: [], entities: [], facts: [], evidence: [], findings: [],
          contradictions: [], knowledgeGaps: [], operationCandidates: [], budget: canonical.executionBasis.policy.budget,
          plannerPolicy: canonical.executionBasis.plannerPolicy, deadlineMonotonicMs: Math.ceil(expiresAt),
        };
        active(); custody.authenticate();
        stage = "runner_execution"; engineInvoked = true;
        let result: InvestigationRunnerResult;
        try { result = await runner.run(runnerInput); } finally { runnerPromiseSettled = true; }
        stage = "result_validation";
        if (result.snapshotId !== canonical.snapshot.id || result.investigationId !== runnerInput.investigationId ||
            result.phase !== "stopped" || !STOPS.includes(result.stop.reason) || typeof result.safeToProject !== "boolean" ||
            result.safeToProject !== result.stop.safeToProject || Object.keys(result.budgetState.budget).length !== Object.keys(canonical.executionBasis.policy.budget).length ||
            Object.entries(canonical.executionBasis.policy.budget).some(([key, value]) =>
              (result.budgetState.budget as unknown as Record<string, number>)[key] !== value)) fail("result_identity_invalid");
        // Preserve genuine settled observations even if cancellation now vetoes success.
        // This projection reads only the settled result, not repository source.
        observed = observations(result);
        runnerResult = Object.freeze({ phase: result.phase, stopReason: result.stop.reason, safeToProject: result.safeToProject });
        active(); custody.authenticate();
        technicalStatus = result.stop.reason === "internal_error" || result.stop.reason === "repository_changed" || result.stop.reason === "safety_blocked" ||
          result.operationRecords.some((record) => record.status === "failed" || record.status === "blocked") ? "runner_returned_with_failures" : "runner_returned";
      } catch (error) {
        failureStage = stage;
        failureCode = safeFailureCode(error);
      } finally {
        // There is no detached Promise.race loser: await the real run before normal cleanup.
        clearTimeout(timer); clean(); runner = undefined; extractors = undefined;
      }
      if (cancellationReason) { technicalStatus = cancellationReason; failureCode = cancellationReason; }
      return Object.freeze<SyntheticOwnedExecutionReceipt>({ profileId: OWNED_SYNTHETIC_EXECUTION_PROFILE,
        technicalStatus, failureStage, failureCode, engineInvoked, primaryInvoked: false, runnerPromiseSettled,
        runnerResult, observations: observed, constructedExtractors: Object.freeze(constructed), identity,
        elapsedMs: Math.max(0, clock.monotonicMs() - started), timeoutMs: verified.timeoutMs,
        publicB1Code: "production_adapter_not_connected", executionAuthority: "none", runnablePermitIssued: false,
        metadataIsByteSeal: false, semanticVerdict: null, fullProductionParity: false, benchmarkReady: false,
        limitations: Object.freeze(["synthetic_path_metadata_only_no_absence_proof", "no_full_task_understanding_or_primary_settlement",
          "no_projection_downstream_authorization_or_task_pack", "no_real_repository_scanner_parity",
          "trusted_dependency_bootstrap_not_os_sandbox", "cooperative_deadline_requires_separate_bounded_child",
          "no_parser_revocation_or_deterministic_gc", "technical_execution_not_owner_quality"]),
      });
    },
    cancel(this: SyntheticOwnedExecutionSession) { receiver(this, arguments.length); cancel("cancelled"); },
    close(this: SyntheticOwnedExecutionSession) { receiver(this, arguments.length); cancel("cancelled"); },
  });
  return session;
}
