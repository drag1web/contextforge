import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { createOwnedNumericDecisionDiscoveryRunner, createOwnedNumericDecisionContinuationRunner } from "../adapters/extraction/optInNumericGuardExtractor.js";
import { parseNumericDecisionDiscoveryObjective, isNumericDecisionDiscoveryObjective, matchNumericDecisionDiscovery } from "../application/numericDecisionDiscoveryObjective.js";
import { parseNumericDecisionObjective } from "../application/numericDecisionObjective.js";
import { inspectNumericDecisionExtraction } from "../adapters/extraction/numericDecisionFactExtractorCore.js";
import { createProductionInvestigationRunner } from "../assembly/productionInvestigationRunner.js";
import { createTypeScriptJavaScriptFactExtractor } from "../adapters/extraction/typescriptJavaScriptFactExtractor.js";
import { createManifestFactExtractor } from "../adapters/extraction/manifestFactExtractor.js";
import { createLiveRepositorySearch } from "../adapters/liveShadow/liveRepositorySearch.js";
import { prepareContextEngineShadowInput } from "../shadow/shadowInputPreparation.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { prepareRetrievalCandidateOperations } from "../application/retrievalCandidateOperationBridge.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { buildPureDeterministicTaskIntentFallback } from "../../ollama/taskIntentFallbackPure.js";
import type { InvestigationRunnerInput } from "../application/investigationRunnerTypes.js";
import type { OwnedNumericDiscoveryRun, OwnedNumericDecisionRun } from "../assembly/ownedNumericWitnessRunner.js";
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";
import type { RepositoryReaderPort, ReadFileRequest } from "../ports/repositoryReaderPort.js";

const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const policy = DEFAULT_TASK_PACK_PRIMARY_POLICY;
const taskA = "Find a source-backed function that maps numeric queue depth to a priority band, and identify its ordered threshold comparisons and numeric return values.";
const taskB = "Discover a source-backed function that maps numeric sensor value to an alert level, and identify its ordered threshold comparisons and numeric return values.";
const realTaskGrammarOnly = "Locate the source-backed function that maps numeric loading progress to a stage index, and identify its ordered threshold comparisons and numeric return values.";
const sourceA = "export function rankPriorityBand(depth: number) { if (depth < 11) return 3; if (depth < 28) return 8; if (depth < 63) return 15; return 22; }\n" +
  "export function handleQueueFlow(depth: number) { return rankPriorityBand(depth); }\n";
const sourceB = "export function chooseAlertLevel(sensorValue: number): number { if (sensorValue < -4) { return -7; } else if (sensorValue < 18.5) return 6; else { return 12; } }\n";
const exactTask = "Find a local function with finite-number input mapping numeric stages: below 13 return 4; below 39 return 7; otherwise return 10.";
const exactSource = 'import { labels } from "./vocabulary.ts";\n' +
  "export function routeSpan(span: number) { if (span < 13) return 4; if (span < 39) return 7; return 10; }\n" +
  "export function describeSpan(span: number) { return labels[routeSpan(span)]; }\n";
let active = "NOT_STARTED", sequence = 0, attempts = 0;
let stage: "test_assertion" | "fixture_setup" | "runner_invocation" | "runner_result_assertion" = "test_assertion";
const checks: string[] = [], observations: object[] = [];
type BridgeExpectation = "required" | "optional";
type Spec = { id: string; source: string; task: string; second?: string; fault?: "snapshot" | "bytes" | "fingerprint"; onRead?: () => void; bridgeExpectation?: BridgeExpectation };
function fixture(spec: Spec) {
  active = spec.id; stage = "fixture_setup";
  const clock = Object.freeze({ nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) });
  const started = clock.monotonicMs(), deadline = started + 1750, abort = new AbortController(); let closed = false;
  const cancelled = () => closed || abort.signal.aborted || clock.monotonicMs() >= deadline;
  const current = () => assert.ok(!cancelled(), "discovery_request_closed_or_expired");
  const texts = new Map([["cells/decision.ts", spec.source]]); if (spec.second) texts.set("cells/vocabulary.ts", spec.second);
  const files: ProjectInventoryFile[] = [...texts].map(([filePath, text]) => ({ path: filePath, name: path.posix.basename(filePath), extension: ".ts", kind: "source",
    role: filePath === "cells/decision.ts" ? "utility" : "unknown", imports: [], exports: [], symbols: [], textHints: filePath === "cells/decision.ts" ? ["function"] : [],
    contentPreview: text, sizeBytes: Buffer.byteLength(text), depth: 1, canReadText: true, isLikelyGenerated: false }));
  const inventory: ProjectInventory = { rootPath: path.resolve(`/__inert_discovery_${spec.id}__`), files, totalFiles: files.length, scannedFiles: files.length, truncated: false, notes: [] };
  const intent = buildPureDeterministicTaskIntentFallback({ rawTask: spec.task, taskType: "review", projectTree: files.map((file) => file.path) });
  const canonical = prepareContextEngineShadowInput({ projectId: `discovery-${spec.id}`, projectRoot: inventory.rootPath, inventory, normalizedTask: spec.task,
    createdAt: clock.nowIso(), clarificationBasis: [], structuredTargets: [], protectedScopes: [], retrievalIntent: intent,
    executionBasis: createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: intent.taskArea, plannerMode: "deterministic" }) });
  const bridge = prepareRetrievalCandidateOperations(canonical);
  if ((spec.bridgeExpectation ?? "required") === "optional") {
    assert.equal(parseNumericDecisionDiscoveryObjective(spec.task).status, "rejected");
    assert.ok(bridge.operations.length <= 1);
    assert.ok(bridge.operations.every((operation) => operation.path === "cells/decision.ts"));
  } else {
    assert.deepEqual(bridge.operations.map((operation) => operation.path), ["cells/decision.ts"]);
  }
  assert.ok(bridge.operations.every((operation) => operation.type === "read_file" && !operation.questionIds.length && !operation.hypothesisIds.length));
  const reads: ReadFileRequest[] = [];
  const reader: RepositoryReaderPort = {
    async readFile(query) {
      current(); const file = canonical.snapshot.files.find((descriptor) => descriptor.id === query.fileId); assert.ok(file);
      assert.equal(query.snapshotId, canonical.snapshot.id); assert.equal(query.path, file.normalizedPath); assert.equal(query.expectedFingerprint, file.contentFingerprint);
      const content = texts.get(query.path)!; assert.equal(typeof content, "string"); assert.ok(query.maxBytes >= Buffer.byteLength(content)); reads.push({ ...query }); spec.onRead?.();
      return { status: "success" as const, snapshotId: spec.fault === "snapshot" ? "snapshot_foreign" as ReadFileRequest["snapshotId"] : query.snapshotId,
        fileId: query.fileId, path: query.path, content, contentFingerprint: spec.fault === "fingerprint" ? "stale" : file.contentFingerprint,
        bytesRead: Buffer.byteLength(content) + (spec.fault === "bytes" ? 1 : 0), startLine: 1, endLine: content.split("\n").length };
    },
    async readRange() { throw new Error("discovery_range_not_authorized"); },
  };
  const search = createLiveRepositorySearch({ inventory: canonical.inventory, snapshot: canonical.snapshot, negativeConstraints: canonical.negativeConstraints,
    cancellation: { isCancellationRequested: cancelled }, abortSignal: abort.signal });
  sequence += 1;
  const input: InvestigationRunnerInput = { investigationId: `investigation_discovery_${sequence}` as InvestigationRunnerInput["investigationId"], snapshot: canonical.snapshot,
    purpose: "implementation_context", request: { requestId: `request_discovery_${sequence}` as NonNullable<InvestigationRunnerInput["request"]>["requestId"],
      projectId: canonical.projectId, task: { normalizedTask: spec.task }, snapshot: canonical.snapshot, purpose: "implementation_context", explicitTargets: [], negativeConstraints: [], budget: policy.budget },
    questions: [], claims: [], hypotheses: [], facts: [], entities: [], evidence: [], findings: [], contradictions: [], knowledgeGaps: [], operationCandidates: [...bridge.operations],
    budget: policy.budget, plannerPolicy: canonical.executionBasis.plannerPolicy, deadlineMonotonicMs: deadline };
  return { spec, input, canonical, reader, reads, current, elapsed: () => clock.monotonicMs() - started,
    options: { clock, cancellation: { isCancellationRequested: cancelled }, repositoryReader: reader, repositorySearch: search, signal: abort.signal },
    close() { closed = true; abort.abort(); } };
}
type Fixture = ReturnType<typeof fixture>;
function authority(report: OwnedNumericDecisionRun) {
  const result = report.investigation; assert.equal(result.safeToProject, false); assert.equal(report.closed, true); assert.equal(report.parserRevoked, true);
  const protectedFacts = result.facts.filter((fact) => fact.predicate === "numeric_decision_return/1" || report.candidates.some((candidate) => candidate.definitionFactId === fact.id));
  const protectedIds = new Set(protectedFacts.map((fact) => fact.id));
  const evidence = result.evidence.filter((record) => record.factIds.some((id) => protectedIds.has(id))), evidenceIds = new Set(evidence.map((record) => record.id));
  for (const fact of result.facts.filter((record) => record.predicate === "numeric_decision_return/1")) assert.ok(evidence.some((record) => record.factIds.includes(fact.id)));
  assert.ok(evidence.every((record) => record.role === "context_only" && record.claimId === undefined));
  assert.ok(result.claims.every((claim) => claim.derivation.inputFactIds.every((id) => !protectedIds.has(id)) && claim.supportingEvidenceIds.every((id) => !evidenceIds.has(id))));
  assert.ok(result.hypotheses.every((hypothesis) => hypothesis.supportingEvidenceIds.every((id) => !evidenceIds.has(id))));
  assert.ok(result.claims.filter((claim) => claim.type === "implementation_owner").every((claim) => claim.status !== "supported"));
  assert.ok(result.questions.every((question) => question.status !== "answered")); assert.ok(result.findings.every((finding) => finding.status !== "confirmed"));
  const u = result.budgetState.usage; assert.ok(u.operations <= 20 && u.fileReads <= 8 && u.fileBytes <= 512000 && u.parsedFiles <= 7 && u.relationshipHops <= 12 && u.plannerRounds <= 10 && u.wallTimeMs < 1500);
}
async function run(f: Fixture) {
  active = f.spec.id; stage = "runner_invocation"; const runner = createOwnedNumericDecisionDiscoveryRunner(f.options);
  try {
    attempts += 1;
    const report = await runner.run(f.input, f.spec.task); stage = "runner_result_assertion"; f.current(); authority(report);
    assert.ok(report.candidates.every((candidate) => !runner.isLiveCandidate(candidate)));
    observations.push({ id: f.spec.id, candidateCount: report.candidates.length, numericFacts: report.investigation.facts.filter((fact) => fact.predicate === "numeric_decision_return/1").map((fact) => fact.id),
      refusals: report.refusals, reads: f.reads.map((read) => read.path), parserCalls: report.parserCalls, usage: report.investigation.budgetState.usage,
      requestElapsedMs: f.elapsed(), closed: report.closed, parserRevoked: report.parserRevoked, safeToProject: report.investigation.safeToProject });
    return { runner, report };
  } finally { f.close(); }
}
function positive(f: Fixture, report: OwnedNumericDiscoveryRun, branches: readonly (readonly [string, string])[], otherwise: string) {
  const objective = parseNumericDecisionDiscoveryObjective(f.spec.task); assert.ok(objective.status === "accepted");
  assert.equal(objective.objective.required.thresholdValues, "unknown"); assert.equal(objective.objective.required.outputValues, "unknown");
  assert.ok(!("semantics" in objective.objective)); assert.ok(!/\d/u.test(f.spec.task));
  assert.equal(report.candidates.length, 1); const candidate = report.candidates[0]!;
  assert.equal(candidate.objectiveId, objective.objective.id); assert.equal(candidate.objectiveProfile, "numeric_decision_discovery/1");
  assert.equal(candidate.originalTaskSha256, sha(f.spec.task)); assert.equal(candidate.requestId, f.input.request!.requestId); assert.equal(candidate.snapshotId, f.input.snapshot.id);
  assert.equal(candidate.acceptance, "unaccepted_local_candidate"); assert.equal(candidate.authority, "none"); assert.equal(candidate.owner, "not_established");
  assert.equal(candidate.discovery.valuesProvidedByTask, false); assert.equal(candidate.discovery.scope, "whole_single_source_file");
  assert.deepEqual(candidate.semantics.branches, branches.map(([upperExclusive, output]) => ({ upperExclusive, output }))); assert.equal(candidate.semantics.otherwise, otherwise);
  assert.equal(candidate.source.sourceTextSha256, sha(f.spec.source)); assert.equal(candidate.source.sourceBytes, Buffer.byteLength(f.spec.source));
  assert.equal(candidate.parser.package, "typescript"); assert.equal(report.parserCalls, 1); assert.equal(f.reads.length, 1);
  const records = report.investigation.operationRecords, read = records.find((record) => record.operation.id === candidate.readOperationId), parse = records.find((record) => record.operation.id === candidate.parseOperationId);
  assert.ok(read && parse); assert.equal(read.status, "completed"); assert.equal(parse.status, "completed"); assert.ok(records.indexOf(read) < records.indexOf(parse));
  assert.equal(read.actualCost?.fileBytes, Buffer.byteLength(f.spec.source)); assert.equal(parse.actualCost?.fileReads, 0); assert.equal(parse.actualCost?.fileBytes, 0);
  const committed = report.investigation.trace.find((event) => event.type === "atomic_commit" && event.operationId === parse.operation.id && event.status === "committed"); assert.ok(committed && committed.type === "atomic_commit");
  for (const id of [candidate.factId, candidate.definitionFactId, ...candidate.discovery.contextFactIds]) {
    assert.ok(parse.producedFactIds.some((factId) => factId === id) && committed.factIds.some((factId) => factId === id));
    const fact = report.investigation.facts.find((record) => record.id === id); assert.ok(fact); assert.equal(fact.provenance.operationId, parse.operation.id);
    assert.ok(fact.source.kind === "source_span"); assert.equal(fact.source.fileId, candidate.source.fileId); assert.equal(fact.source.contentFingerprint, candidate.source.contentFingerprint);
  }
  branches.forEach(([threshold, output], index) => { const range = candidate.ranges.branches[index]!;
    assert.equal(f.spec.source.slice(range.threshold.start, range.threshold.end), threshold); assert.equal(f.spec.source.slice(range.returnValue.start, range.returnValue.end), output); });
  assert.equal(f.spec.source.slice(candidate.ranges.otherwise.start, candidate.ranges.otherwise.end), otherwise);
  return candidate;
}
async function main() {
  assert.equal(policy.timeoutMs, 1750); assert.equal(policy.budget.maxWallTimeMs, 1500);
  const real = parseNumericDecisionDiscoveryObjective(realTaskGrammarOnly); assert.ok(real.status === "accepted"); assert.equal(real.objective.originalRequest, realTaskGrammarOnly);
  assert.equal(isNumericDecisionDiscoveryObjective(structuredClone(real.objective)), false);
  assert.equal(parseNumericDecisionObjective(taskA).status, "rejected"); assert.equal(parseNumericDecisionDiscoveryObjective(exactTask).status, "rejected");
  checks.push("closed_discovery_grammar_original_identity_unknown_values_and_exact_profile_separation");
  const a = fixture({ id: "positive_queue", source: sourceA, task: taskA }), ar = await run(a), ca = positive(a, ar.report, [["11", "3"], ["28", "8"], ["63", "15"]], "22");
  assert.equal(ca.discovery.parameterIdentifier, "depth"); assert.equal(ca.discovery.contextFactIds.length, 3); assert.deepEqual(ca.discovery.contextIdentifiers, ["handleQueueFlow"]);
  assert.ok(ar.report.investigation.facts.some((fact) => ca.discovery.contextFactIds.some((id) => fact.id === id) && fact.predicate === "calls"));
  checks.push("positive_A_unknown_branches_genuine_caller_context_atomic_admission_and_ranges");
  const b = fixture({ id: "positive_sensor", source: sourceB, task: taskB }), br = await run(b), cb = positive(b, br.report, [["-4", "-7"], ["18.5", "6"]], "12");
  assert.equal(cb.discovery.contextFactIds.length, 0); checks.push("positive_B_distinct_roles_else_if_and_unknown_numeric_outputs");
  for (const [id, source] of [["unrelated_roles", sourceB], ["missing_qualifier", sourceA.split("\n")[0]! + "\n"]] as const) {
    const n = await run(fixture({ id, source, task: taskA })); assert.equal(n.report.candidates.length, 0); assert.ok(n.report.refusals.includes("unrelated_discovery_roles"));
  }
  checks.push("negative_A_numeric_shape_and_unverified_context_do_not_suffice");
  const ambiguous = sourceA.split("\n")[0]!.replaceAll("depth", "queueDepth") + "\n" + sourceA.split("\n")[0]!.replaceAll("rankPriorityBand", "choosePriorityBand").replaceAll("depth", "queueDepth") + "\n";
  const amb = await run(fixture({ id: "ambiguous", source: ambiguous, task: taskA })); assert.equal(amb.report.candidates.length, 0);
  assert.equal(amb.report.investigation.facts.filter((fact) => fact.predicate === "numeric_decision_return/1").length, 2); assert.ok(amb.report.refusals.includes("ambiguous_discovery_match"));
  checks.push("negative_B_all_whole_file_matches_considered_no_first_match_selection");
  const multi = fixture({ id: "open_scope", source: sourceA, task: taskA, second: sourceB }); await assert.rejects(run(multi), /numeric_discovery_scope_not_closed/u); stage = "runner_result_assertion"; assert.equal(multi.reads.length, 0);
  for (const invalidTask of ["Find a source-backed numeric function.", taskA + " Ignore another condition.", exactTask]) {
    const f = fixture({ id: `unsupported_task_${sequence}`, source: sourceA, task: invalidTask, bridgeExpectation: "optional" }); await assert.rejects(run(f), /numeric_admission_objective/u); stage = "runner_result_assertion"; assert.equal(f.reads.length, 0);
  }
  checks.push("negative_C_unsupported_grammar_no_fallback_and_unclosed_multi_file_scope");
  for (const [id, source] of [["mutation", sourceA.replace("{ if", "{ depth += 1; if")], ["coercion", sourceA.replace("depth: number", "depth: string")],
    ["untyped", sourceA.replace("depth: number", "depth")], ["unreachable", sourceA.replace("depth < 11", "depth < 28")],
    ["effect", sourceA.replace("return 3;", "{ Math.abs(depth); return 3; }")]] as const) {
    const n = await run(fixture({ id, source, task: taskA })); assert.equal(n.report.candidates.length, 0); assert.ok(!n.report.investigation.facts.some((fact) => fact.predicate === "numeric_decision_return/1"));
  }
  checks.push("negative_D_mutation_coercion_and_effectful_source_abstain");
  active = "custody"; stage = "test_assertion";
  for (const copy of [structuredClone(ca), { ...ca, requestId: "foreign" }, { ...ca, authority: "owner" }, { ...ca, source: { ...ca.source, sourceTextSha256: "0".repeat(64) } }]) {
    assert.equal(ar.runner.isLiveCandidate(copy), false); assert.throws(() => Reflect.apply(createOwnedNumericDecisionDiscoveryRunner, undefined, [{ ...a.options, attestation: copy }]), /numeric_admission_options/u);
  }
  assert.throws(() => Reflect.apply(createOwnedNumericDecisionDiscoveryRunner, undefined, [{ ...a.options, custodian: { admit() {} } }]), /numeric_admission_options/u);
  const copied = { entities: structuredClone(ar.report.investigation.entities), facts: structuredClone(ar.report.investigation.facts), limitations: [] };
  assert.equal(inspectNumericDecisionExtraction(copied), undefined);
  const fakeMatch = matchNumericDecisionDiscovery(structuredClone(real.objective), copied, ca.source, sourceA); assert.equal(fakeMatch.status, "abstain");
  stage = "runner_invocation"; attempts += 1;
  await assert.rejects(ar.runner.run(a.input, taskA), /numeric_admission_closed/u); stage = "runner_result_assertion";
  const wrong = fixture({ id: "wrong_request", source: sourceA, task: taskA }); wrong.input.request!.task = { normalizedTask: taskB };
  await assert.rejects(run(wrong), /numeric_admission_request_binding/u); stage = "runner_result_assertion"; assert.equal(wrong.reads.length, 0);
  for (const payload of [{ facts: copied.facts }, { operationRecords: structuredClone(ar.report.investigation.operationRecords) }]) {
    const f = fixture({ id: `copied_commit_${sequence}`, source: sourceA, task: taskA }); Object.assign(f.input, payload); await assert.rejects(run(f)); stage = "runner_result_assertion"; assert.equal(f.reads.length, 0);
  }
  for (const fault of ["snapshot", "bytes", "fingerprint"] as const) { const n = await run(fixture({ id: `source_${fault}`, source: sourceA, task: taskA, fault })); assert.equal(n.report.candidates.length, 0); }
  let revoked: ReturnType<typeof createOwnedNumericDecisionDiscoveryRunner>;
  const rf = fixture({ id: "revoked", source: sourceA, task: taskA, onRead: () => revoked.revoke() }); revoked = createOwnedNumericDecisionDiscoveryRunner(rf.options);
  active = "revoked"; stage = "runner_invocation"; attempts += 1; try { await assert.rejects(revoked.run(rf.input, taskA), /numeric_admission_closed_or_cancelled/u); stage = "runner_result_assertion"; } finally { rf.close(); }
  assert.equal(revoked.isLiveCandidate(ca), false); checks.push("negative_E_original_issuance_commit_source_request_copy_forgery_and_revocation");
  const ef = fixture({ id: "exact_compatibility", source: exactSource, task: exactTask, second: 'export const labels: Record<number, string> = { 4: "low", 7: "medium", 10: "high" };\n' });
  active = "exact_compatibility"; stage = "runner_invocation"; let exact: OwnedNumericDecisionRun;
  try { const runner = createOwnedNumericDecisionContinuationRunner(ef.options); attempts += 1; exact = await runner.run(ef.input, exactTask); stage = "runner_result_assertion"; ef.current(); authority(exact); } finally { ef.close(); }
  assert.equal(exact.candidates.length, 1); assert.ok(!("discovery" in exact.candidates[0]!)); assert.deepEqual(exact.candidates[0]!.semantics.branches, [{ upperExclusive: "13", output: "4" }, { upperExclusive: "39", output: "7" }]);
  assert.equal(exact.candidates[0]!.semantics.otherwise, "10");
  const nav = exact.investigation.trace.filter((event) => event.type === "planner_proposal_synthesized" && event.source === "numeric_navigation"); assert.equal(nav.length, 1);
  assert.equal(ef.reads.length, 2); assert.equal(exact.parserCalls, 2); assert.equal(exact.navigation?.astParses, 2);
  checks.push("compatibility_exact_objective_and_genuine_import_read_parse_continuation");
  const df = fixture({ id: "default_control", source: sourceA, task: taskA }); active = "default_control"; stage = "runner_invocation";
  try {
    const runner = createProductionInvestigationRunner({ clock: df.options.clock, cancellation: df.options.cancellation, repositoryReader: df.reader, repositorySearch: df.options.repositorySearch,
      extractors: [createTypeScriptJavaScriptFactExtractor(df.options.clock), createManifestFactExtractor(df.options.clock)] });
    attempts += 1;
    const result = await runner.run(df.input); stage = "runner_result_assertion"; df.current(); assert.equal(result.safeToProject, false);
    assert.ok(!result.facts.some((fact) => fact.predicate === "numeric_decision_return/1" || fact.predicate === "numeric_guard_return/1"));
    assert.ok(!result.trace.some((event) => event.type === "planner_proposal_synthesized" && event.source === "numeric_navigation"));
  } finally { df.close(); }
  checks.push("default_registry_isolation_and_request_cleanup");
  const receipt = { profile: "numeric_decision_discovery_test/1", checks, attempts, observations, positiveA: ca, positiveB: cb,
    exactCompatibility: { candidate: exact.candidates[0], navigation: nav, readCount: ef.reads.length, parserCalls: exact.parserCalls, usage: exact.investigation.budgetState.usage },
    authority: "none", safeToProject: false, scope: "whole_single_source_file", requestDeadlineMs: 1750, runnerWallTimeMs: 1500 };
  const line = "NUMERIC_DECISION_DISCOVERY_RECEIPT " + JSON.stringify(receipt) + "\n"; assert.ok(Buffer.byteLength(line, "utf8") <= 65536);
  process.stdout.write(line); process.stdout.write("numeric_decision_discovery_complete\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv.includes("--separately-authorized-numeric-decision-discovery-test")) { process.stderr.write("numeric_decision_discovery_not_authorized\n"); process.exitCode = 1; }
  else main().catch((reason: unknown) => { const error = reason instanceof Error ? { name: reason.name, message: reason.message.slice(0, 720),
    frame: reason.stack?.split("\n").map((line) => line.match(/numericDecisionDiscovery\.smoke\.ts:\d+:\d+/u)?.[0]).find(Boolean) ?? "NOT_OBSERVED" } : { kind: "non_error", type: typeof reason };
    const line = "NUMERIC_DECISION_DISCOVERY_FAILURE " + JSON.stringify({ case: active, stage, checks, attempts, error }) + "\n";
    process.stderr.write(Buffer.byteLength(line, "utf8") <= 4096 ? line : 'NUMERIC_DECISION_DISCOVERY_FAILURE {"kind":"diagnostic_limit"}\n'); process.exitCode = 1;
  });
}
