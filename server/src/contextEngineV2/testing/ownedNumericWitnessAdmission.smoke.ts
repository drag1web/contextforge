import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { createOwnedNumericWitnessRunner } from "../adapters/extraction/optInNumericGuardExtractor.js";
import { createProductionInvestigationRunner } from "../assembly/productionInvestigationRunner.js";
import { createTypeScriptJavaScriptFactExtractor } from "../adapters/extraction/typescriptJavaScriptFactExtractor.js";
import { createManifestFactExtractor } from "../adapters/extraction/manifestFactExtractor.js";
import { createLiveRepositorySearch } from "../adapters/liveShadow/liveRepositorySearch.js";
import { prepareContextEngineShadowInput } from "../shadow/shadowInputPreparation.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { prepareRetrievalCandidateOperations } from "../application/retrievalCandidateOperationBridge.js";
import { createDeterministicOperation } from "../application/operationIdentity.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { buildPureDeterministicTaskIntentFallback } from "../../ollama/taskIntentFallbackPure.js";
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";
import type { InvestigationRunnerInput } from "../application/investigationRunnerTypes.js";
import type { RepositoryReaderPort, ReadFileRequest } from "../ports/repositoryReaderPort.js";
import type { OwnedNumericWitnessRun } from "../assembly/ownedNumericWitnessRunner.js";

// Inert source DATA only. No source application code is executed.
const task = "Find a local function that returns false when its finite-number argument is less than 8 and true otherwise.";
const source = "export function gate(x: number): boolean { if (x < 8) return false; return true; }\n";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const policy = DEFAULT_TASK_PACK_PRIMARY_POLICY;
let attempts = 0, readerCalls = 0;
const checks: string[] = [];

function fixture(text = source, hints = true, fault: "none" | "snapshot" | "file" | "bytes" = "none", onRead?: () => void) {
  const clock = Object.freeze({ nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) });
  const start = clock.monotonicMs(), deadline = start + policy.timeoutMs;
  const abort = new AbortController();
  let closed = false, reads = 0;
  const cancelled = () => closed || abort.signal.aborted || clock.monotonicMs() >= deadline;
  const file: ProjectInventoryFile = { path: "lib/guard.ts", name: "guard.ts", extension: ".ts", kind: "source", role: "utility",
    imports: [], exports: ["gate"], symbols: ["gate"], textHints: hints ? ["function"] : [], contentPreview: text,
    sizeBytes: Buffer.byteLength(text), depth: 1, canReadText: true, isLikelyGenerated: false };
  const inventory: ProjectInventory = { rootPath: path.resolve("/__inert_owned_admission__"), files: [file],
    scannedFiles: 1, totalFiles: 1, truncated: false, notes: [] };
  const intent = buildPureDeterministicTaskIntentFallback({ rawTask: task, taskType: "review", projectTree: [file.path] });
  const canonical = prepareContextEngineShadowInput({ projectId: "owned-admission-test", projectRoot: inventory.rootPath, inventory,
    normalizedTask: task, clarificationBasis: [], structuredTargets: [], protectedScopes: [], createdAt: clock.nowIso(), retrievalIntent: intent,
    executionBasis: createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: intent.taskArea, plannerMode: "deterministic" }) });
  const descriptor = canonical.snapshot.files[0]!;
  const proposals = prepareRetrievalCandidateOperations(canonical);
  const reader: RepositoryReaderPort = Object.freeze({
    async readFile(query: ReadFileRequest) {
      assert.ok(!cancelled(), "reader_lifetime");
      assert.equal(query.snapshotId, canonical.snapshot.id, "reader_snapshot");
      assert.equal(query.fileId, descriptor.id, "reader_file");
      assert.equal(query.path, descriptor.normalizedPath, "reader_path");
      assert.equal(query.expectedFingerprint, descriptor.contentFingerprint, "reader_fingerprint");
      assert.ok(query.maxBytes >= Buffer.byteLength(text), "reader_byte_limit");
      reads += 1; readerCalls += 1; onRead?.();
      return { status: "success" as const, snapshotId: fault === "snapshot" ? "snapshot_foreign" as typeof query.snapshotId : query.snapshotId,
        fileId: fault === "file" ? "file_foreign" as typeof query.fileId : query.fileId, path: query.path,
        content: text, contentFingerprint: descriptor.contentFingerprint, bytesRead: Buffer.byteLength(text) + (fault === "bytes" ? 1 : 0), startLine: 1, endLine: text.split("\n").length };
    },
    async readRange() { throw new Error("range_not_authorized"); },
  });
  const search = createLiveRepositorySearch({ inventory: canonical.inventory, snapshot: canonical.snapshot,
    negativeConstraints: canonical.negativeConstraints, cancellation: { isCancellationRequested: cancelled }, abortSignal: abort.signal });
  const bridge = hints ? [...proposals.operations] : [createDeterministicOperation(canonical.snapshot.id, {
    type: "read_file", path: descriptor.normalizedPath, questionIds: [], hypothesisIds: [], priority: 20,
    reason: "Inspect an inert navigation candidate with no task purpose.", safetyClassification: "safe",
    estimatedCost: { operations: 1, fileReads: 1, fileBytes: file.sizeBytes, parsedFiles: 0, relationshipHops: 0, wallTimeMs: 0, plannerRounds: 0 } })];
  if (hints) assert.ok(bridge.length > 0, "genuine_bridge_required");
  assert.ok(bridge.every((op) => !op.questionIds.length && !op.hypothesisIds.length), "initial_purpose_empty");
  const input: InvestigationRunnerInput = { investigationId: "investigation_owned" as InvestigationRunnerInput["investigationId"],
    snapshot: canonical.snapshot, purpose: "implementation_context", request: {
      requestId: "request_owned" as NonNullable<InvestigationRunnerInput["request"]>["requestId"], projectId: canonical.projectId,
      task: { normalizedTask: task }, snapshot: canonical.snapshot, purpose: "implementation_context", explicitTargets: [], negativeConstraints: [], budget: policy.budget },
    questions: [], claims: [], hypotheses: [], entities: [], facts: [], evidence: [], findings: [], contradictions: [], knowledgeGaps: [],
    operationCandidates: bridge, budget: policy.budget, plannerPolicy: canonical.executionBasis.plannerPolicy, deadlineMonotonicMs: deadline };
  const options = { clock, cancellation: { isCancellationRequested: cancelled }, repositoryReader: reader, repositorySearch: search, signal: abort.signal };
  return { input, options, descriptor, text, get reads() { return reads; },
    current() { assert.ok(!cancelled(), "request_deadline"); },
    close() { closed = true; abort.abort(); } };
}
async function execute(f: ReturnType<typeof fixture>) {
  const runner = createOwnedNumericWitnessRunner(f.options);
  attempts += 1;
  try { const report = await runner.run(f.input, task); f.current(); return { report, runner }; }
  finally { f.close(); }
}
function nativeLimits(report: OwnedNumericWitnessRun): void {
  assert.equal(report.investigation.safeToProject, false, "no_native_projection");
  assert.ok(report.investigation.evidence.every((e) => e.role === "context_only" && e.claimId === undefined), "context_only");
  assert.ok(report.investigation.questions.every((q) => q.status !== "answered"), "no_answer");
  assert.ok(!report.investigation.hypotheses.some((h) => h.status === "supported"), "no_supported_hypothesis");
  assert.ok(!report.investigation.findings.some((f) => f.status === "confirmed"), "no_owner");
  assert.equal(report.closed, true); assert.equal(report.parserRevoked, true);
  assert.deepEqual(report.investigation.budgetState.budget, policy.budget, "unchanged_budget");
}
async function main() {
  assert.equal(policy.timeoutMs, 1750); assert.equal(policy.budget.maxWallTimeMs, 1500);
  const positive = fixture();
  const { report, runner } = await execute(positive);
  assert.equal(report.candidates.length, 1, "one_admitted_candidate");
  assert.equal(report.parserCalls, 1, "one_genuine_extraction"); assert.equal(positive.reads, 1, "one_physical_read");
  nativeLimits(report);
  const candidate = report.candidates[0]!;
  assert.equal(candidate.requestId, positive.input.request!.requestId); assert.equal(candidate.investigationId, report.investigation.investigationId);
  assert.equal(candidate.snapshotId, report.investigation.snapshotId); assert.equal(candidate.source.fileId, positive.descriptor.id);
  assert.equal(candidate.source.contentFingerprint, positive.descriptor.contentFingerprint);
  assert.equal(candidate.source.sourceTextSha256, hash(source)); assert.equal(candidate.source.sourceBytes, Buffer.byteLength(source));
  assert.equal(candidate.originalTaskSha256, hash(task)); assert.equal(candidate.parser.version, "6.0.3");
  assert.equal(candidate.acceptance, "unaccepted_local_candidate"); assert.equal(candidate.authority, "none");
  assert.equal(candidate.owner, "not_established"); assert.equal(candidate.nativeEvidence, "not_promoted");
  assert.ok(Object.isFrozen(candidate) && Object.isFrozen(candidate.source) && Object.isFrozen(candidate.questionIds));
  const records = report.investigation.operationRecords;
  const read = records.find((r) => r.operation.id === candidate.readOperationId)!;
  const parse = records.find((r) => r.operation.id === candidate.parseOperationId)!;
  assert.equal(read.status, "completed"); assert.equal(read.operation.type, "read_file");
  assert.equal(read.actualCost!.fileBytes, Buffer.byteLength(source)); assert.equal(parse.actualCost!.fileBytes, 0);
  assert.equal(parse.status, "completed"); assert.equal(parse.operation.type, "parse_file");
  assert.ok(parse.producedFactIds.includes(candidate.factId as typeof parse.producedFactIds[number]));
  assert.ok(parse.producedFactIds.includes(candidate.definitionFactId as typeof parse.producedFactIds[number]));
  assert.ok(report.investigation.facts.some((f) => f.id === candidate.factId && f.provenance.operationId === parse.operation.id));
  assert.ok(candidate.questionIds.length && candidate.hypothesisIds.length, "real_native_purpose");
  assert.deepEqual(candidate.questionIds, read.operation.questionIds); assert.deepEqual(candidate.hypothesisIds, parse.operation.hypothesisIds);
  assert.ok(report.investigation.trace.some((e) => e.type === "atomic_commit" && e.status === "committed" && e.operationId === parse.operation.id && e.factIds.includes(candidate.factId as typeof e.factIds[number])));
  checks.push("actual_read_parse_atomic_fact_objective_and_native_purpose");

  assert.equal(runner.isLiveCandidate(candidate), false, "settled_scope_invalid");
  for (const copy of [structuredClone(candidate), { ...candidate, authority: "owner" },
    { ...candidate, source: { ...candidate.source, sourceTextSha256: "0".repeat(64) } },
    { ...candidate, requestId: "foreign" }, { ...candidate, snapshotId: "foreign" }]) {
    assert.equal(runner.isLiveCandidate(copy), false, "detached_or_forged_candidate_rejected");
  }
  await assert.rejects(runner.run(positive.input, task), /numeric_admission_closed/u);
  const anotherOwner = createOwnedNumericWitnessRunner(positive.options);
  assert.equal(anotherOwner.isLiveCandidate(candidate), false, "foreign_request_cannot_adopt_candidate");
  anotherOwner.revoke();
  await assert.rejects(anotherOwner.run(positive.input, task), /numeric_admission_closed/u);
  checks.push("settlement_copies_digest_request_snapshot_and_promotion_have_no_authority");

  const fake = { admit() { throw new Error("must_not_call_fake"); }, numericGuardCapabilities() { throw new Error("must_not_call_fake"); } };
  for (const extra of [{ custodian: fake }, { extractors: [{ id: "numeric-guard-fact-extractor", extract: () => structuredClone(report.investigation.facts) }] },
    { attestation: structuredClone(candidate) }, { ownedAdmission: {} }]) {
    assert.throws(() => Reflect.apply(createOwnedNumericWitnessRunner, undefined, [{ ...positive.options, ...extra }]), /numeric_admission_options/u);
  }
  checks.push("fake_custodian_spoofed_extractor_and_detached_attestation_refused");

  const foreign = fixture();
  foreign.input.request!.task = { normalizedTask: task.replace("less than 8", "less than 9") };
  await assert.rejects(execute(foreign), /numeric_admission_request_binding/u);
  assert.equal(foreign.reads, 0); checks.push("wrong_current_task_refused_before_read");

  for (const payload of [{ facts: structuredClone(report.investigation.facts) }, { operationRecords: [structuredClone(parse)] },
    { operationRecords: [{ ...structuredClone(parse), status: "failed" }] }]) {
    const f = fixture(); Object.assign(f.input, payload);
    await assert.rejects(execute(f)); assert.equal(f.reads, 0);
  }
  checks.push("copied_extraction_and_copied_failed_or_uncommitted_records_not_importable");

  for (const fault of ["snapshot", "file", "bytes"] as const) {
    const { report: refused } = await execute(fixture(source, true, fault));
    assert.equal(refused.candidates.length, 0); assert.equal(refused.parserCalls, 0); nativeLimits(refused);
  }
  checks.push("wrong_read_snapshot_file_and_actual_bytes_abstain");

  const unrelated = await execute(fixture(source.replace("x < 8", "x < 9")));
  assert.equal(unrelated.report.candidates.length, 0);
  assert.ok(unrelated.report.refusals.includes("no_unique_semantic_match")); nativeLimits(unrelated.report);
  checks.push("unrelated_genuine_fact_refused");

  const broken = await execute(fixture("export function gate( {\n"));
  assert.equal(broken.report.candidates.length, 0); assert.ok(broken.report.refusals.includes("incomplete_extraction"));
  checks.push("syntax_failure_cannot_admit_uncommitted_behavior");

  const missingPurpose = await execute(fixture(source, false));
  assert.equal(missingPurpose.report.candidates.length, 0);
  assert.ok(missingPurpose.report.refusals.includes("task_purpose_or_exact_inheritance"));
  checks.push("correct_bytes_and_semantics_without_search_purpose_refused");

  let revocable: ReturnType<typeof createOwnedNumericWitnessRunner>;
  const revokedFixture = fixture(source, true, "none", () => revocable.revoke());
  revocable = createOwnedNumericWitnessRunner(revokedFixture.options); attempts += 1;
  try { await assert.rejects(revocable.run(revokedFixture.input, task), /numeric_admission_closed_or_cancelled/u); }
  finally { revokedFixture.close(); }
  assert.equal(revocable.isLiveCandidate(candidate), false); checks.push("revocation_invalidates_before_parse_and_cleans");

  const normal = fixture(); attempts += 1;
  try {
    const ordinary = createProductionInvestigationRunner({ clock: normal.options.clock, cancellation: normal.options.cancellation,
      repositoryReader: normal.options.repositoryReader, repositorySearch: normal.options.repositorySearch,
      extractors: [createTypeScriptJavaScriptFactExtractor(normal.options.clock), createManifestFactExtractor(normal.options.clock)] });
    const result = await ordinary.run(normal.input); normal.current();
    assert.ok(!result.facts.some((f) => f.predicate === "numeric_guard_return/1"), "default_does_not_activate_numeric");
    assert.equal(Object.hasOwn(result, "candidates"), false); assert.equal(result.safeToProject, false);
  } finally { normal.close(); }
  checks.push("ordinary_runtime_does_not_implicitly_activate_admission");

  process.stdout.write("OWNED_NUMERIC_WITNESS_TEST " + JSON.stringify({ checks, attempts, readerCalls,
    candidateCount: report.candidates.length, parserCalls: report.parserCalls, committedRead: read.status, committedParse: parse.status,
    sourceBytes: candidate.source.sourceBytes, sourceSha256: candidate.source.sourceTextSha256,
    acceptance: candidate.acceptance, authority: candidate.authority, safeToProject: report.investigation.safeToProject,
    usage: report.investigation.budgetState.usage, closed: report.closed, parserRevoked: report.parserRevoked }) + "\n");
  process.stdout.write("owned_numeric_witness_admission_complete\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv.includes("--separately-authorized-owned-numeric-witness-test")) {
    process.stderr.write("owned_numeric_witness_test_not_authorized\n"); process.exitCode = 1;
  } else main().catch((reason: unknown) => {
    const diagnostic = reason instanceof Error ? { name: reason.name, message: reason.message.slice(0, 1024),
      frames: (reason.stack ?? "").split("\n").slice(1, 5).map((s) => s.slice(0, 240)) } : { kind: "non_error", type: typeof reason };
    process.stderr.write("OWNED_NUMERIC_WITNESS_FAILURE " + JSON.stringify(diagnostic) + "\n"); process.exitCode = 1;
  });
}
