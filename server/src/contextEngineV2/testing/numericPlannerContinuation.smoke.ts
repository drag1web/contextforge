import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { createOwnedNumericContinuationRunner, createOwnedNumericWitnessRunner } from "../adapters/extraction/optInNumericGuardExtractor.js";
import { createProductionInvestigationRunner } from "../assembly/productionInvestigationRunner.js";
import { createTypeScriptJavaScriptFactExtractor } from "../adapters/extraction/typescriptJavaScriptFactExtractor.js";
import { createManifestFactExtractor } from "../adapters/extraction/manifestFactExtractor.js";
import { createLiveRepositorySearch } from "../adapters/liveShadow/liveRepositorySearch.js";
import { prepareContextEngineShadowInput } from "../shadow/shadowInputPreparation.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { prepareRetrievalCandidateOperations } from "../application/retrievalCandidateOperationBridge.js";
import { createDeterministicInvestigationPlanner, resolveExplicitRelativeImport } from "../application/deterministicInvestigationPlanner.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { buildPureDeterministicTaskIntentFallback } from "../../ollama/taskIntentFallbackPure.js";
import type { InvestigationRunnerInput, InvestigationRunnerResult, DeterministicPlannerState } from "../application/investigationRunnerTypes.js";
import type { OwnedNumericWitnessRun } from "../assembly/ownedNumericWitnessRunner.js";
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";
import type { RepositoryReaderPort, ReadFileRequest } from "../ports/repositoryReaderPort.js";

const task = "Find a local function that returns false when its finite-number argument is less than 8 and true otherwise.";
const body = "export function gate(x: number): boolean { if (x < 8) return false; return true; }\n";
const policy = DEFAULT_TASK_PACK_PRIMARY_POLICY;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
type Configuration = { specifier?: string | null; unrelated?: boolean; fault?: "snapshot" | "bytes" | "fingerprint";
  broken?: boolean; duplicateLead?: boolean; exhausted?: boolean; onRead?: () => void };
let attempts = 0;
const checks: string[] = [];

function fixture(config: Configuration = {}) {
  const clock = Object.freeze({ nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) });
  const started = clock.monotonicMs(), deadline = started + policy.timeoutMs, abort = new AbortController();
  let closed = false;
  const cancelled = () => closed || abort.signal.aborted || clock.monotonicMs() >= deadline;
  const current = () => assert.ok(!cancelled(), "source_closed_or_request_expired");
  const specifier = config.specifier === undefined ? "./neighbor.ts" : config.specifier;
  const text = (specifier ? `import ${JSON.stringify(specifier)};\n` : "") +
    (config.broken ? "export function gate( {\n" : config.unrelated ? body.replace("x < 8", "x < 9") : body);
  const neighbor = config.duplicateLead ? "export function helper() { return 0; }\n" : "export const marker = 1;\n";
  const texts = new Map([["src/entry.ts", text], ["src/neighbor.ts", neighbor]]);
  const files: ProjectInventoryFile[] = [...texts].map<ProjectInventoryFile>(([filePath, content], index) => ({ path: filePath,
    name: path.posix.basename(filePath), extension: ".ts", kind: "source", role: index === 0 ? "utility" : "unknown", imports: [], exports: [], symbols: [],
    // Truthful sparse navigation metadata; import lead is NOT seeded here.
    textHints: index === 0 || config.duplicateLead ? ["function"] : [], contentPreview: content,
    sizeBytes: Buffer.byteLength(content), depth: 1, canReadText: true, isLikelyGenerated: false }));
  const inventory: ProjectInventory = { rootPath: path.resolve("/__inert_numeric_continuation__"), files, totalFiles: 2,
    scannedFiles: 2, truncated: false, notes: [] };
  const intent = buildPureDeterministicTaskIntentFallback({ rawTask: task, taskType: "review", projectTree: files.map((f) => f.path) });
  const canonical = prepareContextEngineShadowInput({ projectId: "numeric-continuation-test", projectRoot: inventory.rootPath, inventory,
    normalizedTask: task, createdAt: clock.nowIso(), clarificationBasis: [], structuredTargets: [], protectedScopes: [], retrievalIntent: intent,
    executionBasis: createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: intent.taskArea, plannerMode: "deterministic" }) });
  const bridge = prepareRetrievalCandidateOperations(canonical);
  assert.ok(bridge.operations.length > 0, "genuine_navigation_bridge");
  assert.ok(bridge.operations.every((op) => !op.questionIds.length && !op.hypothesisIds.length));
  if (!config.duplicateLead) assert.deepEqual(bridge.operations.map((op) => op.path), ["src/entry.ts"], "target_not_injected_as_bridge_lead");
  const reads: ReadFileRequest[] = [];
  const reader: RepositoryReaderPort = {
    async readFile(query) {
      current();
      const file = canonical.snapshot.files.find((f) => f.id === query.fileId)!;
      assert.ok(file, "reader_canonical_file"); assert.equal(query.snapshotId, canonical.snapshot.id);
      assert.equal(query.path, file.normalizedPath); assert.equal(query.expectedFingerprint, file.contentFingerprint);
      const content = texts.get(file.normalizedPath)!; assert.equal(typeof content, "string");
      assert.ok(query.maxBytes >= Buffer.byteLength(content)); reads.push({ ...query }); config.onRead?.();
      return { status: "success" as const, snapshotId: config.fault === "snapshot" ? "snapshot_foreign" as typeof query.snapshotId : query.snapshotId,
        fileId: query.fileId, path: query.path, content, contentFingerprint: config.fault === "fingerprint" ? "stale-fingerprint" : file.contentFingerprint,
        bytesRead: Buffer.byteLength(content) + (config.fault === "bytes" ? 1 : 0), startLine: 1, endLine: content.split("\n").length };
    },
    async readRange() { throw new Error("range_not_authorized"); },
  };
  const search = createLiveRepositorySearch({ inventory: canonical.inventory, snapshot: canonical.snapshot,
    negativeConstraints: canonical.negativeConstraints, cancellation: { isCancellationRequested: cancelled }, abortSignal: abort.signal });
  // A lower negative-case budget forces exhaustion; global policy is untouched.
  const budget = config.exhausted ? { ...policy.budget, maxOperations: 4 } : policy.budget;
  const input: InvestigationRunnerInput = { investigationId: "investigation_continuation" as InvestigationRunnerInput["investigationId"],
    snapshot: canonical.snapshot, purpose: "implementation_context", request: {
      requestId: "request_continuation" as NonNullable<InvestigationRunnerInput["request"]>["requestId"], projectId: canonical.projectId,
      task: { normalizedTask: task }, snapshot: canonical.snapshot, purpose: "implementation_context", explicitTargets: [], negativeConstraints: [], budget },
    questions: [], claims: [], hypotheses: [], facts: [], entities: [], evidence: [], findings: [], contradictions: [], knowledgeGaps: [],
    operationCandidates: [...bridge.operations], budget, plannerPolicy: canonical.executionBasis.plannerPolicy, deadlineMonotonicMs: deadline };
  const options = { clock, cancellation: { isCancellationRequested: cancelled }, repositoryReader: reader, repositorySearch: search, signal: abort.signal };
  return { options, input, canonical, bridge, reads, reader, text, texts, current, elapsed: () => clock.monotonicMs() - started,
    close() { closed = true; abort.abort(); } };
}
function navigationTrace(result: InvestigationRunnerResult) {
  return result.trace.filter((e) => e.type === "planner_proposal_synthesized" && e.source === "numeric_navigation");
}
function noAuthority(result: InvestigationRunnerResult) {
  assert.equal(result.safeToProject, false);
  assert.ok(result.evidence.every((e) => e.role === "context_only" && e.claimId === undefined));
  assert.ok(result.questions.every((q) => q.status !== "answered"));
  assert.ok(result.hypotheses.every((h) => h.status !== "supported"));
  assert.ok(result.findings.every((f) => f.status !== "confirmed"));
}
async function run(f: ReturnType<typeof fixture>, witnessOnly = false) {
  attempts += 1;
  const runner = witnessOnly ? createOwnedNumericWitnessRunner(f.options) : createOwnedNumericContinuationRunner(f.options);
  try { const report = await runner.run(f.input, task); f.current(); return { report, runner, elapsedMs: f.elapsed() }; }
  finally { f.close(); }
}
async function main() {
  assert.equal(policy.timeoutMs, 1750); assert.equal(policy.budget.maxWallTimeMs, 1500);
  const f = fixture(), { report, runner, elapsedMs } = await run(f), result = report.investigation;
  noAuthority(result);
  assert.equal(report.candidates.length, 1, "genuine_admission");
  const candidate = report.candidates[0]!;
  assert.equal(candidate.source.sourceTextSha256, sha(f.text)); assert.equal(candidate.acceptance, "unaccepted_local_candidate");
  assert.equal(candidate.authority, "none"); assert.equal(candidate.requestId, f.input.request!.requestId);
  const sourceParse = result.operationRecords.find((r) => r.operation.id === candidate.parseOperationId)!;
  assert.equal(sourceParse.status, "completed");
  assert.ok(sourceParse.producedFactIds.some((id) => id === candidate.factId));
  assert.ok(sourceParse.producedFactIds.some((id) => id === candidate.definitionFactId));
  const imports = result.facts.filter((fact) => fact.kind === "relation" && fact.predicate === "imports" && fact.provenance.operationId === sourceParse.operation.id);
  assert.equal(imports.length, 1, "actual_committed_source_import");
  const relation = imports[0]!; assert.ok(relation.kind === "relation");
  const specifier = relation.object.attributes?.moduleSpecifier; assert.equal(typeof specifier, "string");
  assert.ok(typeof specifier === "string");
  const target = resolveExplicitRelativeImport(candidate.source.path, specifier, f.canonical.snapshot.files)!;
  assert.ok(target && target.id !== candidate.source.fileId, "actual_import_resolves_to_distinct_current_descriptor");
  assert.ok(!f.bridge.operations.some((op) => op.path === target.normalizedPath), "continuation_not_a_seeded_target");
  const synthesized = navigationTrace(result);
  assert.equal(synthesized.length, 1, "native_planner_selected_one_navigation_operation");
  const proposal = synthesized[0]!; assert.ok(proposal.type === "planner_proposal_synthesized");
  assert.equal(proposal.operationType, "read_file");
  const selected = result.trace.find((e) => e.type === "operation_selected" && e.operationId === proposal.operationId)!;
  assert.ok(selected && selected.type === "operation_selected");
  const record = result.operationRecords.find((r) => r.operation.id === proposal.operationId)!;
  assert.ok(record.operation.type === "read_file"); assert.equal(record.operation.path, target.normalizedPath); assert.equal(record.status, "completed");
  assert.equal(record.actualCost!.fileBytes, target.sizeBytes);
  const commitIndex = result.trace.findIndex((e) => e.type === "atomic_commit" && e.status === "committed" && e.operationId === sourceParse.operation.id);
  assert.ok(commitIndex >= 0 && result.trace.indexOf(proposal) > commitIndex && result.trace.indexOf(selected) > commitIndex, "admission_before_next_live_plan");
  const navigation = report.navigation; assert.ok(navigation); assert.ok(navigation.projections >= 1);
  assert.equal(f.reads.filter((r) => r.path === target.normalizedPath).length, 1);
  assert.equal(f.reads.length, 2); assert.equal(report.parserCalls, 2); assert.equal(navigation.astParses, 2, "one_actual_AST_parse_per_source");
  assert.equal(result.budgetState.usage.fileReads, 2); assert.equal(result.budgetState.usage.parsedFiles, 2);
  assert.equal(report.closed, true); assert.equal(report.parserRevoked, true); assert.equal(runner.isLiveCandidate(candidate), false);
  await assert.rejects(f.reader.readFile(f.reads[0]!), /source_closed_or_request_expired/u);
  checks.push("live_admission_real_committed_import_native_planner_selection_and_execution");

  const control = await run(fixture(), true);
  assert.equal(control.report.candidates.length, 1); assert.equal(control.report.navigation, undefined);
  assert.equal(navigationTrace(control.report.investigation).length, 0);
  checks.push("witness_only_control_does_not_reactivate_post_run_candidate");

  const copies = [structuredClone(candidate), { ...candidate, snapshotId: "foreign" }, { ...candidate, requestId: "foreign" },
    { ...candidate, source: { ...candidate.source, sourceTextSha256: "0".repeat(64) } }, { ...candidate, authority: "owner" }];
  for (const copy of copies) {
    assert.equal(runner.isLiveCandidate(copy), false);
    assert.throws(() => Reflect.apply(createOwnedNumericContinuationRunner, undefined, [{ ...f.options, navigationCandidates: [copy] }]), /numeric_admission_options/u);
  }
  assert.throws(() => Reflect.apply(createOwnedNumericContinuationRunner, undefined, [{ ...f.options, custodian: { admit() {} } }]), /numeric_admission_options/u);
  await assert.rejects(runner.run(f.input, task), /numeric_admission_closed/u);
  // Inert post-run planner data: no active-source capability, no token recovery.
  const detached: DeterministicPlannerState = { snapshotId: result.snapshotId, snapshot: f.input.snapshot,
    taskUnderstanding: f.input.request!.task, explicitTargets: [], negativeConstraints: [], questions: result.questions, claims: result.claims,
    hypotheses: result.hypotheses, evidence: result.evidence, facts: result.facts, contradictions: result.contradictions,
    knowledgeGaps: result.knowledgeGaps, findings: result.findings, entities: result.entities, coverage: result.coverage,
    budgetState: result.budgetState, operationCandidates: [], operationRecords: result.operationRecords, policy: f.input.plannerPolicy, repositoryChanged: false };
  Object.assign(detached, { navigationCandidates: copies });
  assert.ok(createDeterministicInvestigationPlanner().proposeNextOperations(detached).synthesizedOperationSources.every((e) => e.source !== "numeric_navigation"));
  checks.push("copied_foreign_stale_spoofed_promoted_or_settled_DTO_cannot_supply_active_source");

  const wrongRequest = fixture(); wrongRequest.input.request!.task = { normalizedTask: task.replace("less than 8", "less than 9") };
  await assert.rejects(run(wrongRequest), /numeric_admission_request_binding/u); assert.equal(wrongRequest.reads.length, 0);
  const importedHistory = fixture(); Object.assign(importedHistory.input, { operationRecords: [structuredClone(sourceParse)] });
  await assert.rejects(run(importedHistory)); assert.equal(importedHistory.reads.length, 0);
  checks.push("wrong_request_and_copied_commit_history_refused_before_execution");

  for (const fault of ["snapshot", "bytes", "fingerprint"] as const) {
    const negative = await run(fixture({ fault }));
    assert.equal(negative.report.candidates.length, 0); assert.equal(navigationTrace(negative.report.investigation).length, 0); noAuthority(negative.report.investigation);
  }
  const broken = await run(fixture({ broken: true }));
  assert.equal(broken.report.candidates.length, 0); assert.equal(navigationTrace(broken.report.investigation).length, 0);
  checks.push("wrong_snapshot_bytes_fingerprint_or_missing_committed_parse_abstain");

  const unrelated = await run(fixture({ unrelated: true }));
  assert.equal(unrelated.report.candidates.length, 0); assert.equal(navigationTrace(unrelated.report.investigation).length, 0); noAuthority(unrelated.report.investigation);
  for (const specifier of [null, "./missing.ts", "./entry.ts"]) {
    const negative = await run(fixture({ specifier }));
    assert.equal(negative.report.candidates.length, 1); assert.equal(navigationTrace(negative.report.investigation).length, 0);
    assert.equal(negative.report.navigation!.projections, 0);
  }
  checks.push("unrelated_behavior_missing_relationship_out_of_snapshot_and_self_cycle_abstain");

  const duplicateFixture = fixture({ duplicateLead: true });
  assert.ok(duplicateFixture.bridge.operations.length > 1, "genuine_existing_target_lead");
  const duplicate = await run(duplicateFixture);
  assert.equal(navigationTrace(duplicate.report.investigation).length, 0);
  assert.ok([...duplicateFixture.texts.keys()].every((p) => duplicateFixture.reads.filter((r) => r.path === p).length <= 1));
  const exhaustedFixture = fixture({ exhausted: true }), exhausted = await run(exhaustedFixture);
  assert.equal(navigationTrace(exhausted.report.investigation).length, 0); assert.equal(exhausted.report.investigation.budgetState.usage.operations, 4);
  assert.equal(exhaustedFixture.reads.length, 1);
  checks.push("existing_or_visited_leads_and_exhausted_budget_do_not_repeat_or_expand_work");

  let revocable: ReturnType<typeof createOwnedNumericContinuationRunner>;
  const revocation = fixture({ onRead: () => revocable.revoke() }); revocable = createOwnedNumericContinuationRunner(revocation.options);
  attempts += 1;
  try { await assert.rejects(revocable.run(revocation.input, task), /numeric_admission_closed_or_cancelled/u); }
  finally { revocation.close(); }
  assert.equal(revocable.isLiveCandidate(candidate), false);
  checks.push("revocation_cannot_continue_or_recover_an_admission");

  const ordinary = fixture(); attempts += 1;
  try {
    const defaultRunner = createProductionInvestigationRunner({ clock: ordinary.options.clock, cancellation: ordinary.options.cancellation,
      repositoryReader: ordinary.options.repositoryReader, repositorySearch: ordinary.options.repositorySearch,
      extractors: [createTypeScriptJavaScriptFactExtractor(ordinary.options.clock), createManifestFactExtractor(ordinary.options.clock)] });
    const defaultResult = await defaultRunner.run(ordinary.input); ordinary.current(); noAuthority(defaultResult);
    assert.equal(navigationTrace(defaultResult).length, 0); assert.ok(!defaultResult.facts.some((fact) => fact.predicate === "numeric_guard_return/1"));
  } finally { ordinary.close(); }
  checks.push("ordinary_default_runtime_does_not_enable_numeric_navigation");

  const receipt = { profile: "numeric_planner_continuation_test/1", checks, attempts,
    candidate: { objectiveId: candidate.objectiveId, factId: candidate.factId, readOperationId: candidate.readOperationId,
      parseOperationId: candidate.parseOperationId, source: candidate.source, acceptance: candidate.acceptance, authority: candidate.authority },
    relationship: { id: relation.id, predicate: relation.predicate, source: relation.source, provenance: relation.provenance, moduleSpecifier: specifier },
    target: { id: target.id, snapshotId: target.snapshotId, path: target.normalizedPath, fingerprint: target.contentFingerprint },
    plannerProposal: proposal, selected, completed: { operation: record.operation, status: record.status, actualCost: record.actualCost },
    navigation: report.navigation, physicalReads: f.reads.length, parserCalls: report.parserCalls, usage: result.budgetState.usage,
    safeToProject: result.safeToProject, owner: "not_established", nativeEvidence: "context_only", closed: report.closed, parserRevoked: report.parserRevoked,
    requestElapsedMs: elapsedMs, requestDeadlineMs: policy.timeoutMs, positiveDeadlineAssertionPassed: true };
  assert.ok(Buffer.byteLength(JSON.stringify(receipt), "utf8") < 32768, "bounded_receipt");
  process.stdout.write("NUMERIC_PLANNER_CONTINUATION_TEST " + JSON.stringify(receipt) + "\n");
  process.stdout.write("numeric_planner_continuation_complete\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv.includes("--separately-authorized-numeric-planner-continuation-test")) {
    process.stderr.write("numeric_planner_continuation_not_authorized\n"); process.exitCode = 1;
  } else main().catch((reason: unknown) => {
    const diagnostic = reason instanceof Error ? { name: reason.name, message: reason.message.slice(0, 720),
      frames: (reason.stack ?? "").split("\n").slice(1, 5).map((line) => line.slice(0, 180)) } : { kind: "non_error", type: typeof reason };
    const line = "NUMERIC_PLANNER_CONTINUATION_FAILURE " + JSON.stringify(diagnostic) + "\n";
    process.stderr.write(Buffer.byteLength(line, "utf8") <= 4096 ? line : 'NUMERIC_PLANNER_CONTINUATION_FAILURE {"kind":"diagnostic_limit"}\n');
    process.exitCode = 1;
  });
}
