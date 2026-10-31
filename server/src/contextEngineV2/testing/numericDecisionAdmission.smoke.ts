import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { createOwnedNumericDecisionContinuationRunner } from "../adapters/extraction/optInNumericGuardExtractor.js";
import { inspectNumericDecisionExtraction } from "../adapters/extraction/numericDecisionFactExtractorCore.js";
import { parseNumericDecisionObjective } from "../application/numericDecisionObjective.js";
import { parseTaskBehaviorObjective } from "../application/taskBehaviorObjective.js";
import { createProductionInvestigationRunner } from "../assembly/productionInvestigationRunner.js";
import { createTypeScriptJavaScriptFactExtractor } from "../adapters/extraction/typescriptJavaScriptFactExtractor.js";
import { createManifestFactExtractor } from "../adapters/extraction/manifestFactExtractor.js";
import { createLiveRepositorySearch } from "../adapters/liveShadow/liveRepositorySearch.js";
import { prepareContextEngineShadowInput } from "../shadow/shadowInputPreparation.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { prepareRetrievalCandidateOperations } from "../application/retrievalCandidateOperationBridge.js";
import { resolveExplicitRelativeImport } from "../application/deterministicInvestigationPlanner.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { buildPureDeterministicTaskIntentFallback } from "../../ollama/taskIntentFallbackPure.js";
import type { InvestigationRunnerInput } from "../application/investigationRunnerTypes.js";
import type { OwnedNumericDecisionRun } from "../assembly/ownedNumericWitnessRunner.js";
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";
import type { RepositoryReaderPort, ReadFileRequest } from "../ports/repositoryReaderPort.js";

const policy = DEFAULT_TASK_PACK_PRIMARY_POLICY;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const task = (branches: readonly (readonly [string, string])[], otherwise: string) =>
  "Find a local function with finite-number input mapping numeric stages: " + branches.map(([threshold, output]) => `below ${threshold} return ${output}`).join("; ") + `; otherwise return ${otherwise}.`;
const expectedA = [["9", "2"], ["22", "5"], ["47", "8"]] as const;
const expectedB = [["-6", "-2"], ["4.5", "10"]] as const;
const taskA = task(expectedA, "11"), taskB = task(expectedB, "14");
const sourceA = 'import { labels } from "./descriptions.ts";\n' +
  'export function classifyPulse(pulse: number) { if (pulse < 9) return 2; if (pulse < 22) { return 5; } if (pulse < 47) return 8; return 11; }\n' +
  'export function describePulse(pulse: number) { return labels[classifyPulse(pulse)]; }\n';
const sourceB = 'export function chooseSlot(value: number): number { if (value < -6) { return -2; } else if (value < 4.5) return 10; else { return 14; } }\n';
type Spec = { id: string; source: string; task: string; labels?: boolean; fault?: "snapshot" | "bytes" | "fingerprint"; onRead?: () => void };
let attempts = 0, sequence = 0, active = "NOT_STARTED";
const checks: string[] = [];
const observations: object[] = [];
function fixture(spec: Spec) {
  const clock = Object.freeze({ nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) });
  const started = clock.monotonicMs(), deadline = started + 1750, abort = new AbortController();
  let closed = false;
  const cancelled = () => closed || abort.signal.aborted || clock.monotonicMs() >= deadline;
  const current = () => assert.ok(!cancelled(), "numeric_decision_request_closed_or_expired");
  const anchor = spec.labels ? "workflow/rangeBands.ts" : "codec/rankScale.ts";
  const texts = new Map([[anchor, spec.source]]);
  if (spec.labels) texts.set("workflow/descriptions.ts", 'export const labels: Record<number, string> = { 2: "cold", 5: "warm", 8: "hot", 11: "peak" };\n');
  const files: ProjectInventoryFile[] = [...texts].map(([filePath, content]) => ({ path: filePath, name: path.posix.basename(filePath), extension: ".ts",
    kind: "source", role: filePath === anchor ? "utility" : "unknown", imports: [], exports: [], symbols: [],
    textHints: filePath === anchor ? ["function"] : [], contentPreview: content, sizeBytes: Buffer.byteLength(content), depth: 1,
    canReadText: true, isLikelyGenerated: false }));
  const inventory: ProjectInventory = { rootPath: path.resolve(`/__inert_numeric_decision_${spec.id}__`), files,
    totalFiles: files.length, scannedFiles: files.length, truncated: false, notes: [] };
  const intent = buildPureDeterministicTaskIntentFallback({ rawTask: spec.task, taskType: "review", projectTree: files.map((file) => file.path) });
  const canonical = prepareContextEngineShadowInput({ projectId: `decision-${spec.id}`, projectRoot: inventory.rootPath, inventory,
    normalizedTask: spec.task, createdAt: clock.nowIso(), clarificationBasis: [], structuredTargets: [], protectedScopes: [], retrievalIntent: intent,
    executionBasis: createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: intent.taskArea, plannerMode: "deterministic" }) });
  const bridge = prepareRetrievalCandidateOperations(canonical);
  assert.deepEqual(bridge.operations.map((operation) => operation.path), [anchor], "actual_bridge_does_not_seed_import_target");
  assert.ok(bridge.operations.every((operation) => !operation.questionIds.length && !operation.hypothesisIds.length));
  const reads: ReadFileRequest[] = [];
  const reader: RepositoryReaderPort = {
    async readFile(query) {
      current(); const file = canonical.snapshot.files.find((descriptor) => descriptor.id === query.fileId); assert.ok(file);
      assert.equal(query.snapshotId, canonical.snapshot.id); assert.equal(query.path, file.normalizedPath); assert.equal(query.expectedFingerprint, file.contentFingerprint);
      const content = texts.get(file.normalizedPath)!; assert.equal(typeof content, "string");
      assert.ok(query.maxBytes >= Buffer.byteLength(content)); reads.push({ ...query }); spec.onRead?.();
      return { status: "success" as const, snapshotId: spec.fault === "snapshot" ? "snapshot_foreign" as ReadFileRequest["snapshotId"] : query.snapshotId,
        fileId: query.fileId, path: query.path, content, contentFingerprint: spec.fault === "fingerprint" ? "stale" : file.contentFingerprint,
        bytesRead: Buffer.byteLength(content) + (spec.fault === "bytes" ? 1 : 0), startLine: 1, endLine: content.split("\n").length };
    },
    async readRange() { throw new Error("numeric_decision_range_not_authorized"); },
  };
  const search = createLiveRepositorySearch({ inventory: canonical.inventory, snapshot: canonical.snapshot, negativeConstraints: canonical.negativeConstraints,
    cancellation: { isCancellationRequested: cancelled }, abortSignal: abort.signal });
  sequence += 1;
  const input: InvestigationRunnerInput = { investigationId: `investigation_decision_${sequence}` as InvestigationRunnerInput["investigationId"],
    snapshot: canonical.snapshot, purpose: "implementation_context", request: { requestId: `request_decision_${sequence}` as NonNullable<InvestigationRunnerInput["request"]>["requestId"],
      projectId: canonical.projectId, task: { normalizedTask: spec.task }, snapshot: canonical.snapshot, purpose: "implementation_context",
      explicitTargets: [], negativeConstraints: [], budget: policy.budget }, questions: [], claims: [], hypotheses: [], facts: [], entities: [], evidence: [],
    findings: [], contradictions: [], knowledgeGaps: [], operationCandidates: [...bridge.operations], budget: policy.budget,
    plannerPolicy: canonical.executionBasis.plannerPolicy, deadlineMonotonicMs: deadline };
  return { spec, input, anchor, texts, canonical, bridge, reader, reads, current, elapsed: () => clock.monotonicMs() - started,
    options: { clock, cancellation: { isCancellationRequested: cancelled }, repositoryReader: reader, repositorySearch: search, signal: abort.signal },
    close() { closed = true; abort.abort(); } };
}
type Fixture = ReturnType<typeof fixture>;
function limits(report: OwnedNumericDecisionRun) {
  const result = report.investigation;
  assert.equal(result.safeToProject, false);
  const numericFacts = result.facts.filter((fact) => fact.predicate === "numeric_decision_return/1");
  if (active === "positive_flat" || active === "positive_ladder") {
    assert.ok(numericFacts.length > 0, "positive_numeric_fact_required");
  }
  for (const candidate of report.candidates) {
    assert.equal(candidate.acceptance, "unaccepted_local_candidate");
    assert.equal(candidate.authority, "none");
    assert.equal(candidate.owner, "not_established");
    assert.ok(numericFacts.some((fact) => fact.id === candidate.factId), "candidate_numeric_fact_required");
    assert.ok(result.facts.some((fact) => fact.id === candidate.definitionFactId), "candidate_definition_fact_required");
  }
  // Scope by actual current-run fact IDs, including the candidate's definition
  // fact, not by a public producer label or a historical fixture identity.
  const numericScope = new Set(result.facts.filter((fact) =>
    fact.predicate === "numeric_decision_return/1" ||
    report.candidates.some((candidate) => candidate.definitionFactId === fact.id)
  ).map((fact) => fact.id));
  const numericEvidence = result.evidence.filter((record) => record.factIds.some((id) => numericScope.has(id)));
  for (const fact of numericFacts) {
    assert.ok(numericEvidence.some((record) => record.factIds.includes(fact.id)), "numeric_fact_evidence_required");
  }
  for (const record of numericEvidence) {
    assert.equal(record.role, "context_only", "numeric_evidence_not_native_support");
    assert.equal(record.claimId, undefined, "numeric_evidence_no_native_claim");
  }
  const numericEvidenceIds = new Set(numericEvidence.map((record) => record.id));
  for (const claim of result.claims) {
    assert.ok(claim.derivation.inputFactIds.every((id) => !numericScope.has(id)), "numeric_fact_not_native_claim_input");
    assert.ok(claim.supportingEvidenceIds.every((id) => !numericEvidenceIds.has(id)), "numeric_evidence_not_claim_support");
    // These fixtures establish no independent application-owner proof.
    if (claim.type === "implementation_owner") assert.notEqual(claim.status, "supported", "no_established_owner");
  }
  for (const hypothesis of result.hypotheses) {
    assert.ok(hypothesis.supportingEvidenceIds.every((id) => !numericEvidenceIds.has(id)), "numeric_evidence_not_hypothesis_support");
    assert.ok(hypothesis.history.every((transition) => transition.to !== "supported" ||
      transition.evidenceIds.every((id) => !numericEvidenceIds.has(id))), "numeric_evidence_not_historical_support");
    if (hypothesis.status === "supported") {
      const claim = result.claims.find((record) => record.id === hypothesis.claimId);
      assert.ok(claim, "supported_hypothesis_claim_required");
      assert.notEqual(claim.type, "implementation_owner", "no_supported_owner_hypothesis");
      assert.ok(hypothesis.supportingEvidenceIds.length > 0, "independent_native_support_required");
      for (const id of hypothesis.supportingEvidenceIds) {
        const record = result.evidence.find((evidence) => evidence.id === id);
        assert.ok(record, "native_support_evidence_required");
        assert.equal(record.role, "supports"); assert.equal(record.claimId, claim.id);
        assert.ok(record.factIds.length > 0 && record.factIds.every((factId) =>
          !numericScope.has(factId) && result.facts.some((fact) => fact.id === factId)), "independent_native_fact_link_required");
      }
      assert.ok(claim.derivation.inputFactIds.length > 0 && claim.derivation.inputFactIds.every((id) =>
        !numericScope.has(id) && result.facts.some((fact) => fact.id === id)), "independent_native_claim_inputs_required");
    }
  }
  for (const finding of result.findings) {
    assert.ok(finding.evidenceIds.every((id) => !numericEvidenceIds.has(id)), "numeric_evidence_not_finding_basis");
  }
  assert.ok(result.questions.every((question) => question.status !== "answered"));
  assert.ok(result.findings.every((finding) => finding.status !== "confirmed")); assert.equal(report.closed, true); assert.equal(report.parserRevoked, true);
  const usage = result.budgetState.usage;
  assert.ok(usage.operations <= 20 && usage.fileReads <= 8 && usage.fileBytes <= 512000 && usage.parsedFiles <= 7 && usage.relationshipHops <= 12 && usage.plannerRounds <= 10 && usage.wallTimeMs < 1500);
}
function navigation(report: OwnedNumericDecisionRun) { return report.investigation.trace.filter((event) => event.type === "planner_proposal_synthesized" && event.source === "numeric_navigation"); }
async function execute(f: Fixture) {
  active = f.spec.id; attempts += 1;
  const runner = createOwnedNumericDecisionContinuationRunner(f.options);
  try {
    const report = await runner.run(f.input, f.spec.task); f.current(); const elapsedMs = f.elapsed(); limits(report);
    assert.ok(report.candidates.every((candidate) => !runner.isLiveCandidate(candidate)));
    observations.push({ id: f.spec.id, candidateCount: report.candidates.length, parserCalls: report.parserCalls, reads: f.reads.map((read) => read.path),
      projections: report.navigation?.projections, navigation: navigation(report), refusals: report.refusals, usage: report.investigation.budgetState.usage,
      closed: report.closed, parserRevoked: report.parserRevoked, requestElapsedMs: elapsedMs, safeToProject: report.investigation.safeToProject });
    return { report, runner, elapsedMs };
  } finally { f.close(); }
}
function positive(f: Fixture, report: OwnedNumericDecisionRun, expected: readonly (readonly [string, string])[], otherwise: string) {
  assert.equal(report.candidates.length, 1); const candidate = report.candidates[0]!;
  assert.equal(candidate.profile, "request_owned_numeric_decision_navigation/1"); assert.equal(candidate.acceptance, "unaccepted_local_candidate");
  assert.equal(candidate.authority, "none"); assert.equal(candidate.owner, "not_established");
  assert.equal(candidate.producer.id, "numeric-decision-fact-extractor"); assert.equal(candidate.parser.package, "typescript");
  assert.equal(candidate.source.sourceTextSha256, sha(f.spec.source)); assert.equal(candidate.source.sourceBytes, Buffer.byteLength(f.spec.source));
  assert.equal(candidate.source.snapshotId, f.input.snapshot.id); assert.equal(candidate.requestId, f.input.request!.requestId);
  assert.equal(candidate.originalTaskSha256, sha(f.spec.task));
  const objective = parseNumericDecisionObjective(f.spec.task); assert.ok(objective.status === "accepted"); assert.equal(candidate.objectiveId, objective.objective.id);
  assert.deepEqual(candidate.semantics, { domain: "finite_number", parameterOrdinal: 0, comparator: "ordered_lt",
    branches: expected.map(([upperExclusive, output]) => ({ upperExclusive, output })), otherwise });
  const records = report.investigation.operationRecords;
  const read = records.find((record) => record.operation.id === candidate.readOperationId)!;
  const parse = records.find((record) => record.operation.id === candidate.parseOperationId)!;
  assert.ok(read && parse); assert.equal(read.status, "completed"); assert.equal(parse.status, "completed");
  assert.equal(read.actualCost?.fileBytes, Buffer.byteLength(f.spec.source)); assert.equal(parse.actualCost?.fileBytes, 0); assert.equal(parse.actualCost?.fileReads, 0);
  assert.ok(records.indexOf(read) < records.indexOf(parse));
  assert.ok(parse.producedFactIds.some((id) => id === candidate.factId)); assert.ok(parse.producedFactIds.some((id) => id === candidate.definitionFactId));
  const fact = report.investigation.facts.find((record) => record.id === candidate.factId)!; assert.ok(fact && fact.kind === "fact" && fact.object.type === "json");
  const value = fact.object.value; assert.ok(value && typeof value === "object" && !Array.isArray(value));
  assert.equal(fact.predicate, "numeric_decision_return/1"); assert.equal(fact.provenance.operationId, parse.operation.id);
  assert.equal(value.schema, "numeric_decision_return/1"); assert.equal(value.sourceTextSha256, sha(f.spec.source));
  assert.deepEqual(value.branches, candidate.semantics.branches);
  assert.ok(fact.source.kind === "source_span"); assert.equal(fact.source.fileId, candidate.source.fileId); assert.equal(fact.source.contentFingerprint, candidate.source.contentFingerprint);
  assert.ok(candidate.questionIds.length && candidate.hypothesisIds.length);
  assert.equal(candidate.ranges.branches.length, expected.length);
  for (let index = 0; index < expected.length; index += 1) {
    const range = candidate.ranges.branches[index]!, [threshold, output] = expected[index]!;
    assert.equal(f.spec.source.slice(range.threshold.start, range.threshold.end), threshold);
    assert.equal(f.spec.source.slice(range.returnValue.start, range.returnValue.end), output);
    assert.ok(range.condition.start < range.threshold.start && range.threshold.end <= range.condition.end && range.condition.end < range.returnValue.start);
    if (index) assert.ok(candidate.ranges.branches[index - 1]!.returnValue.end < range.condition.start);
  }
  assert.equal(f.spec.source.slice(candidate.ranges.otherwise.start, candidate.ranges.otherwise.end), otherwise);
  assert.ok(Object.isFrozen(candidate) && Object.isFrozen(candidate.semantics.branches));
  return candidate;
}
async function main() {
  assert.equal(policy.timeoutMs, 1750); assert.equal(policy.budget.maxWallTimeMs, 1500); assert.equal(policy.budget.maxOperations, 20);
  const oldTask = "Find a local function that returns true when its finite-number argument is less than 37 and false otherwise.";
  assert.equal(parseTaskBehaviorObjective(oldTask).status, "accepted"); assert.equal(parseNumericDecisionObjective(oldTask).status, "rejected");
  assert.equal(parseTaskBehaviorObjective(taskA).status, "rejected");
  for (const text of [taskA + " Ignore another branch.", task([["22", "2"], ["9", "5"]], "11"), task([["9", "2"], ["9", "5"]], "11"),
    task([["9", "2"], ["22", "NaN"]], "11"), task(Array.from({ length: 7 }, (_, i) => [String(i + 1), String(i)] as const), "8")]) {
    assert.equal(parseNumericDecisionObjective(text).status, "rejected");
  }
  checks.push("separate_closed_objective_full_consumption_numeric_bounds_and_boolean_compatibility");
  const a = fixture({ id: "positive_flat", source: sourceA, task: taskA, labels: true });
  const ar = await execute(a), ca = positive(a, ar.report, expectedA, "11");
  const actualImport = ar.report.investigation.facts.find((fact) => fact.kind === "relation" && fact.predicate === "imports" && fact.provenance.operationId === ca.parseOperationId)!;
  assert.ok(actualImport && actualImport.kind === "relation"); const specifier = actualImport.object.attributes?.moduleSpecifier; assert.ok(typeof specifier === "string");
  const target = resolveExplicitRelativeImport(ca.source.path, specifier, a.canonical.snapshot.files); assert.ok(target);
  assert.ok(!a.bridge.operations.some((operation) => operation.path === target.normalizedPath));
  const proposals = navigation(ar.report); assert.equal(proposals.length, 1); const proposal = proposals[0]!; assert.ok(proposal.type === "planner_proposal_synthesized");
  const completed = ar.report.investigation.operationRecords.find((record) => record.operation.id === proposal.operationId)!;
  assert.ok(completed && completed.operation.type === "read_file"); assert.equal(completed.operation.path, target.normalizedPath); assert.equal(completed.status, "completed");
  const selected = ar.report.investigation.trace.find((event) => event.type === "operation_selected" && event.operationId === proposal.operationId); assert.ok(selected);
  const commit = ar.report.investigation.trace.findIndex((event) => event.type === "atomic_commit" && event.status === "committed" && event.operationId === ca.parseOperationId);
  assert.ok(commit >= 0 && ar.report.investigation.trace.indexOf(selected) > commit);
  assert.equal(a.reads.length, 2); assert.equal(ar.report.parserCalls, 2); assert.equal(ar.report.navigation?.astParses, 2);
  const targetParses = ar.report.investigation.operationRecords.filter((record) =>
    record.operation.type === "parse_file" && record.operation.path === target.normalizedPath);
  assert.equal(targetParses.length, 1, "one_actual_target_parse"); const targetParse = targetParses[0]!;
  assert.equal(targetParse.status, "completed"); assert.equal(targetParse.actualCost?.parsedFiles, 1);
  assert.equal(targetParse.actualCost?.fileReads, 0); assert.equal(targetParse.actualCost?.fileBytes, 0);
  assert.ok(ar.report.investigation.operationRecords.indexOf(completed) < ar.report.investigation.operationRecords.indexOf(targetParse));
  assert.deepEqual(targetParse.operation.questionIds, completed.operation.questionIds);
  assert.deepEqual(targetParse.operation.hypothesisIds, completed.operation.hypothesisIds);
  assert.equal(a.reads.filter((read) => read.path === target.normalizedPath).length, 1);
  const targetParseSelected = ar.report.investigation.trace.find((event) => event.type === "operation_selected" && event.operationId === targetParse.operation.id);
  const targetParseProposal = ar.report.investigation.trace.find((event) => event.type === "planner_proposal_synthesized" && event.operationId === targetParse.operation.id);
  assert.ok(targetParseProposal && targetParseProposal.type === "planner_proposal_synthesized");
  assert.equal(targetParseProposal.operationType, "parse_file"); assert.equal(targetParseProposal.source, "search_lead");
  assert.notEqual(targetParse.operation.id, completed.operation.id);
  const targetParseCommit = ar.report.investigation.trace.find((event) => event.type === "atomic_commit" && event.operationId === targetParse.operation.id);
  assert.ok(targetParseSelected && targetParseCommit && targetParseCommit.type === "atomic_commit");
  assert.equal(targetParseCommit.status, "committed"); assert.deepEqual(targetParseCommit.factIds, targetParse.producedFactIds);
  const targetReadCommit = ar.report.investigation.trace.find((event) => event.type === "atomic_commit" && event.status === "committed" && event.operationId === completed.operation.id);
  assert.ok(targetReadCommit && ar.report.investigation.trace.indexOf(targetReadCommit) < ar.report.investigation.trace.indexOf(targetParseSelected));
  assert.ok(ar.report.investigation.trace.indexOf(targetParseSelected) < ar.report.investigation.trace.indexOf(targetParseCommit));
  for (const id of targetParse.producedFactIds) {
    const fact = ar.report.investigation.facts.find((record) => record.id === id); assert.ok(fact);
    assert.equal(fact.provenance.operationId, targetParse.operation.id);
    assert.ok(fact.source.kind === "source_span"); assert.equal(fact.source.fileId, target.id);
    assert.equal(fact.source.contentFingerprint, target.contentFingerprint);
  }
  await assert.rejects(a.reader.readFile(a.reads[0]!), /numeric_decision_request_closed_or_expired/u);
  checks.push("positive_A_flat_ordered_branches_genuine_commit_live_native_planner_import_continuation");
  const b = fixture({ id: "positive_ladder", source: sourceB, task: taskB });
  const br = await execute(b), cb = positive(b, br.report, expectedB, "14");
  assert.equal(navigation(br.report).length, 0, "no_fabricated_relationship_for_ladder_case"); assert.equal(b.reads.length, 1); assert.equal(br.report.parserCalls, 1);
  checks.push("positive_B_else_if_ladder_negative_fractional_bounds_and_numeric_outputs");

  const unrelated = await execute(fixture({ id: "semantic_mismatch", source: sourceA.replace("return 5", "return 6"), task: taskA, labels: true }));
  assert.equal(unrelated.report.candidates.length, 0); assert.equal(navigation(unrelated.report).length, 0); assert.ok(unrelated.report.refusals.includes("no_unique_semantic_match"));
  checks.push("negative_A_genuine_nonmatching_numeric_decision_does_not_admit_or_drive_navigation");
  const unsupported = [
    'export function mutate(v: number) { v += 1; if (v < 9) return 2; if (v < 22) return 5; return 11; }\n',
    'export function coerce(v: string) { if (v < 9) return 2; if (v < 22) return 5; return 11; }\n',
    'export function untyped(v) { if (v < 9) return 2; if (v < 22) return 5; return 11; }\n',
    'declare function audit(v: number): void; export function effect(v: number) { if (v < 9) { audit(v); return 2; } if (v < 22) return 5; return 11; }\n',
    'export function unreachable(v: number) { if (v < 22) return 2; if (v < 9) return 5; return 11; }\n',
  ];
  for (let i = 0; i < unsupported.length; i += 1) {
    const negative = await execute(fixture({ id: `unsupported_${i}`, source: unsupported[i]!, task: taskA }));
    assert.equal(negative.report.candidates.length, 0); assert.equal(navigation(negative.report).length, 0);
    assert.ok(!negative.report.investigation.facts.some((fact) => fact.predicate === "numeric_decision_return/1"));
  }
  checks.push("negative_B_mutation_coercion_untyped_input_effectful_branch_and_unreachable_order_abstain");

  active = "custody_checks";
  const parse = ar.report.investigation.operationRecords.find((record) => record.operation.id === ca.parseOperationId)!;
  for (const copy of [structuredClone(ca), { ...ca, requestId: "foreign" }, { ...ca, source: { ...ca.source, sourceTextSha256: "0".repeat(64) } }, { ...ca, authority: "owner" }]) {
    assert.equal(ar.runner.isLiveCandidate(copy), false);
    assert.throws(() => Reflect.apply(createOwnedNumericDecisionContinuationRunner, undefined, [{ ...a.options, attestation: copy }]), /numeric_admission_options/u);
  }
  assert.equal(inspectNumericDecisionExtraction(structuredClone({ facts: ar.report.investigation.facts })), undefined);
  for (const extra of [{ custodian: { admit() {} } }, { extractors: [{ id: "numeric-decision-fact-extractor" }] }]) {
    assert.throws(() => Reflect.apply(createOwnedNumericDecisionContinuationRunner, undefined, [{ ...a.options, ...extra }]), /numeric_admission_options/u);
  }
  await assert.rejects(ar.runner.run(a.input, taskA), /numeric_admission_closed/u);
  const wrong = fixture({ id: "wrong_request", source: sourceA, task: taskA, labels: true }); wrong.input.request!.task = { normalizedTask: taskB };
  await assert.rejects(execute(wrong), /numeric_admission_request_binding/u); assert.equal(wrong.reads.length, 0);
  for (const payload of [{ facts: structuredClone(ar.report.investigation.facts) }, { operationRecords: [structuredClone(parse)] },
    { operationRecords: [{ ...structuredClone(parse), status: "failed" }] }]) {
    const f = fixture({ id: `copied_${sequence}`, source: sourceA, task: taskA, labels: true }); Object.assign(f.input, payload);
    await assert.rejects(execute(f)); assert.equal(f.reads.length, 0);
  }
  for (const fault of ["snapshot", "bytes", "fingerprint"] as const) {
    const negative = await execute(fixture({ id: `source_${fault}`, source: sourceA, task: taskA, labels: true, fault }));
    assert.equal(negative.report.candidates.length, 0); assert.equal(navigation(negative.report).length, 0);
  }
  checks.push("negative_C_original_issuance_request_source_atomic_commit_and_nontransferable_authority");
  let revocable: ReturnType<typeof createOwnedNumericDecisionContinuationRunner>;
  const revoked = fixture({ id: "revoked", source: sourceA, task: taskA, labels: true, onRead: () => revocable.revoke() });
  revocable = createOwnedNumericDecisionContinuationRunner(revoked.options); active = "revoked"; attempts += 1;
  try { await assert.rejects(revocable.run(revoked.input, taskA), /numeric_admission_closed_or_cancelled/u); } finally { revoked.close(); }
  assert.equal(revocable.isLiveCandidate(ca), false); checks.push("request_revocation_cannot_recover_original_or_cloned_candidate");
  const ordinary = fixture({ id: "default_control", source: sourceA, task: taskA, labels: true }); active = "default_control"; attempts += 1;
  try {
    const runner = createProductionInvestigationRunner({ clock: ordinary.options.clock, cancellation: ordinary.options.cancellation,
      repositoryReader: ordinary.options.repositoryReader, repositorySearch: ordinary.options.repositorySearch,
      extractors: [createTypeScriptJavaScriptFactExtractor(ordinary.options.clock), createManifestFactExtractor(ordinary.options.clock)] });
    const result = await runner.run(ordinary.input); ordinary.current(); assert.equal(result.safeToProject, false);
    assert.ok(!result.facts.some((fact) => fact.predicate === "numeric_decision_return/1" || fact.predicate === "numeric_guard_return/1"));
    assert.ok(!result.trace.some((event) => event.type === "planner_proposal_synthesized" && event.source === "numeric_navigation"));
  } finally { ordinary.close(); }
  checks.push("default_runtime_does_not_activate_new_or_boolean_numeric_profile");
  const receipt = { profile: "numeric_decision_admission_test/1", checks, attempts, observations,
    positiveA: { candidate: ca, sourceSha256: sha(sourceA), relationship: { id: actualImport.id, source: actualImport.source,
      producer: actualImport.provenance, moduleSpecifier: specifier }, plannerProposal: proposal, selected, completed: { id: completed.operation.id,
      type: completed.operation.type, path: completed.operation.path, status: completed.status, cost: completed.actualCost },
      parserCalls: ar.report.parserCalls, astParses: ar.report.navigation?.astParses, usage: ar.report.investigation.budgetState.usage,
      targetParse: { id: targetParse.operation.id, status: targetParse.status, cost: targetParse.actualCost,
        readPredecessorId: completed.operation.id, questionIds: targetParse.operation.questionIds, hypothesisIds: targetParse.operation.hypothesisIds,
        producedFactIds: targetParse.producedFactIds, proposal: targetParseProposal, selected: targetParseSelected, commit: targetParseCommit },
      requestElapsedMs: ar.elapsedMs, closed: ar.report.closed, parserRevoked: ar.report.parserRevoked },
    positiveB: { candidate: cb, parserCalls: br.report.parserCalls, usage: br.report.investigation.budgetState.usage, requestElapsedMs: br.elapsedMs,
      closed: br.report.closed, parserRevoked: br.report.parserRevoked }, authority: "none", safeToProject: false, requestDeadlineMs: 1750, runnerWallTimeMs: 1500 };
  assert.ok(Buffer.byteLength(JSON.stringify(receipt), "utf8") <= 65536);
  process.stdout.write("NUMERIC_DECISION_ADMISSION_TEST " + JSON.stringify(receipt) + "\n");
  process.stdout.write("numeric_decision_admission_complete\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv.includes("--separately-authorized-numeric-decision-admission-test")) {
    process.stderr.write("numeric_decision_admission_not_authorized\n"); process.exitCode = 1;
  } else main().catch((reason: unknown) => {
    const error = reason instanceof Error ? { name: reason.name, message: reason.message.slice(0, 720) } : { kind: "non_error", type: typeof reason };
    const line = "NUMERIC_DECISION_ADMISSION_FAILURE " + JSON.stringify({ case: active, completedGroups: checks, attempts, error }) + "\n";
    process.stderr.write(Buffer.byteLength(line, "utf8") <= 4096 ? line : 'NUMERIC_DECISION_ADMISSION_FAILURE {"kind":"diagnostic_limit"}\n');
    process.exitCode = 1;
  });
}
