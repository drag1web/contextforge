import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openScopedRealSource } from "./scopedRealSourceSnapshot.js";
import { createOwnedNumericDecisionDiscoveryRunner } from "../adapters/extraction/optInNumericGuardExtractor.js";
import { parseNumericDecisionDiscoveryObjective } from "../application/numericDecisionDiscoveryObjective.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import type { InvestigationRunnerInput } from "../application/investigationRunnerTypes.js";

const TASK = "Locate the source-backed function that maps numeric loading progress to a stage index, and identify its ordered threshold comparisons and numeric return values.";
const SOURCE = "apps/desktop/renderer/src/components/ui/LoadingOverlay.tsx";
const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
function emit(prefix: string, value: unknown) {
  const line = prefix + " " + JSON.stringify(value) + "\n";
  assert.ok(Buffer.byteLength(line, "utf8") <= 131072, "real_discovery_diagnostic_limit"); process.stdout.write(line);
}
async function main() {
  assert.equal(sha(TASK), "e4993dc458b930c6a2dcfaf19a6d03a6fb3f58feb93c7d306d9c6e3b9232726a");
  const objective = parseNumericDecisionDiscoveryObjective(TASK); assert.ok(objective.status === "accepted");
  assert.equal(objective.objective.originalRequest, TASK); assert.equal(objective.objective.required.thresholdValues, "unknown");
  assert.equal(objective.objective.required.outputValues, "unknown"); assert.ok(!("semantics" in objective.objective));
  assert.equal(process.platform, "win32"); assert.equal(process.env.CE2_REAL_SOURCE_NATIVE_CHAIN_GUARDED, "1");
  const abort = new AbortController(); let closed = false, requestDeadline: number | undefined;
  const clock = { nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) };
  const cancelled = () => closed || abort.signal.aborted || (requestDeadline !== undefined && clock.monotonicMs() >= requestDeadline);
  const physical = await openScopedRealSource({ root: fileURLToPath(new URL("../../../../", import.meta.url)), relativePath: SOURCE,
    expectedByteSha256: "b9ce9226a699d49787b8e6f0e69e11f4cf0ba598aa7cdf6661bc62ea4bb565d3",
    expectedNativeFileId: process.env.CE2_REAL_SOURCE_NATIVE_FILE_ID ?? "", cancellation: { isCancellationRequested: cancelled }, signal: abort.signal, nowIso: clock.nowIso });
  try {
    emit("REAL_NUMERIC_DISCOVERY_SNAPSHOT", { snapshot: physical.snapshot, source: physical.audit(), taskSha256: sha(TASK),
      objective: { profile: objective.objective.profile, id: objective.objective.id, inputRoles: objective.objective.inputRoleTokens,
        outputRoles: objective.objective.outputRoleTokens, required: objective.objective.required }, coverage: "One expressly permitted physical file, NOT whole repository" });
    const policy = DEFAULT_TASK_PACK_PRIMARY_POLICY;
    const execution = createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: "general", plannerMode: "deterministic" });
    const started = clock.monotonicMs(); requestDeadline = started + policy.timeoutMs;
    const input: InvestigationRunnerInput = { investigationId: `real_discovery_${sha(physical.snapshot.id + TASK).slice(0, 24)}` as InvestigationRunnerInput["investigationId"],
      snapshot: physical.snapshot, purpose: "implementation_context", request: {
        requestId: `real_discovery_request_${sha(physical.snapshot.id + TASK).slice(0, 24)}` as NonNullable<InvestigationRunnerInput["request"]>["requestId"],
        projectId: physical.snapshot.projectId, task: { normalizedTask: TASK }, snapshot: physical.snapshot, purpose: "implementation_context",
        explicitTargets: [], negativeConstraints: [], budget: policy.budget },
      questions: [], claims: [], hypotheses: [], facts: [], entities: [], evidence: [], findings: [], contradictions: [], knowledgeGaps: [], operationCandidates: [],
      budget: policy.budget, plannerPolicy: execution.plannerPolicy, deadlineMonotonicMs: requestDeadline };
    const runner = createOwnedNumericDecisionDiscoveryRunner({ clock, cancellation: { isCancellationRequested: cancelled },
      repositoryReader: physical.reader, repositorySearch: physical.search, signal: abort.signal });
    const report = await runner.run(input, TASK), result = report.investigation, requestElapsedMs = clock.monotonicMs() - started;
    assert.ok(requestElapsedMs < 1750 && !cancelled(), "real_discovery_deadline");
    const verified = await physical.verifyBytes();
    const numericFacts = result.facts.filter((fact) => fact.predicate === "numeric_decision_return/1");
    const ids = new Set(numericFacts.map((fact) => fact.id));
    const evidence = result.evidence.filter((record) => record.factIds.some((id) => ids.has(id)));
    const evidenceIds = new Set(evidence.map((record) => record.id));
    const checks = {
      numericEvidence: evidence.every((record) => record.role === "context_only" && record.claimId === undefined) && numericFacts.every((fact) => evidence.some((record) => record.factIds.includes(fact.id))),
      numericClaimSeparation: result.claims.every((claim) => claim.derivation.inputFactIds.every((id) => !ids.has(id)) && claim.supportingEvidenceIds.every((id) => !evidenceIds.has(id))),
      numericHypothesisSeparation: result.hypotheses.every((h) => h.supportingEvidenceIds.every((id) => !evidenceIds.has(id))),
      noOwner: result.claims.filter((claim) => claim.type === "implementation_owner").every((claim) => claim.status !== "supported"),
      noTaskAnswer: result.questions.every((q) => q.status !== "answered") && result.findings.every((f) => f.status !== "confirmed"),
      safeToProjectFalse: result.safeToProject === false,
      scopeClosed: report.closed && report.parserRevoked && report.candidates.every((c) => !runner.isLiveCandidate(c)),
      singlePhysicalRunnerRead: physical.audit().runnerReads.length === 1,
      candidateLineage: report.candidates.every((c) => c.requestId === input.request!.requestId && c.snapshotId === physical.snapshot.id && c.originalTaskSha256 === sha(TASK) &&
        c.source.sourceTextSha256 === sha(verified) && c.acceptance === "unaccepted_local_candidate" && c.authority === "none" && c.owner === "not_established" &&
        result.operationRecords.some((r) => r.operation.id === c.parseOperationId && r.status === "completed" && r.producedFactIds.some((id) => id === c.factId))),
    };
    const offsets = report.candidates.map((candidate) => ({ factId: candidate.factId,
      thresholds: candidate.ranges.branches.map((range, i) => ({ value: verified.slice(range.threshold.start, range.threshold.end),
        matches: verified.slice(range.threshold.start, range.threshold.end) === candidate.semantics.branches[i]!.upperExclusive })),
      outputs: candidate.ranges.branches.map((range, i) => ({ value: verified.slice(range.returnValue.start, range.returnValue.end),
        matches: verified.slice(range.returnValue.start, range.returnValue.end) === candidate.semantics.branches[i]!.output })),
      otherwise: { value: verified.slice(candidate.ranges.otherwise.start, candidate.ranges.otherwise.end),
        matches: verified.slice(candidate.ranges.otherwise.start, candidate.ranges.otherwise.end) === candidate.semantics.otherwise } }));
    const relationships = result.facts.filter((fact) => fact.kind === "relation" && ["calls", "contains"].includes(fact.predicate));
    await physical.close();
    emit("REAL_NUMERIC_DISCOVERY_OBSERVATION", { taskSha256: sha(TASK), snapshotId: result.snapshotId,
      investigationId: result.investigationId, candidates: report.candidates, refusals: report.refusals, numericFacts, numericEvidence: evidence,
      roleRelationships: relationships.map((fact) => ({ id: fact.id, predicate: fact.predicate, subject: fact.subject,
        object: fact.kind === "relation" ? fact.object : null, source: fact.source, provenance: fact.provenance })),
      operationRecords: result.operationRecords.map((r) => ({ id: r.operation.id, key: r.operation.deduplicationKey, type: r.operation.type,
        path: "path" in r.operation ? r.operation.path : null, querySha256: "query" in r.operation ? sha(r.operation.query) : null,
        questionIds: r.operation.questionIds, hypothesisIds: r.operation.hypothesisIds, status: r.status, actualCost: r.actualCost, producedFactIds: r.producedFactIds })),
      trace: result.trace.filter((event) => ["seed_interpreted", "planner_proposal_synthesized", "operation_selected", "atomic_commit", "operation_completed"].includes(event.type)),
      questions: result.questions.map((q) => ({ id: q.id, category: q.category, status: q.status })),
      hypotheses: result.hypotheses.map((h) => ({ id: h.id, claimId: h.claimId, status: h.status })),
      claims: result.claims.map((c) => ({ id: c.id, type: c.type, status: c.status, derivation: c.derivation })),
      findings: result.findings.map((f) => ({ id: f.id, status: f.status })), safeToProject: result.safeToProject,
      parserCalls: report.parserCalls, navigation: report.navigation, budget: result.budgetState, stop: result.stop,
      requestElapsedMs, requestDeadlinePassed: requestElapsedMs < 1750, closed: report.closed, parserRevoked: report.parserRevoked,
      filesystem: physical.audit(), sourceRanges: offsets, checks });
    assert.ok(Object.values(checks).every(Boolean), "real_discovery_source_or_authority_check");
    assert.ok(offsets.every((o) => o.thresholds.every((v) => v.matches) && o.outputs.every((v) => v.matches) && o.otherwise.matches), "real_discovery_source_range");
    process.stdout.write("real_numeric_discovery_pilot_complete\n");
  } finally { await physical.close(); closed = true; abort.abort(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv.includes("--separately-authorized-real-numeric-discovery-pilot")) { process.stderr.write("real_numeric_discovery_not_authorized\n"); process.exitCode = 1; }
  else main().catch((error: unknown) => { process.stderr.write("REAL_NUMERIC_DISCOVERY_FAILURE " + JSON.stringify({
    name: error instanceof Error ? error.name : "non_error", message: error instanceof Error ? error.message.slice(0, 600) : "NOT_OBSERVED",
    frame: error instanceof Error ? error.stack?.match(/realNumericDecisionDiscoveryPilot\.smoke\.ts:\d+:\d+/u)?.[0] ?? "NOT_OBSERVED" : "NOT_OBSERVED" }) + "\n"); process.exitCode = 1; });
}
