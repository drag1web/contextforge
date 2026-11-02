import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import * as presentation from "../assembly/numericDiscoveryPreviewRunner.js";
import { createOwnedNumericDecisionDiscoveryRunner } from "../assembly/ownedNumericWitnessRunner.js";
import { parseNumericDecisionDiscoveryObjective } from "../application/numericDecisionDiscoveryObjective.js";
import type { NumericDiscoveryCitation, NumericDiscoveryPreview } from "../application/numericDiscoveryPreview.js";
import type { OwnedNumericDiscoveryRun } from "../assembly/ownedNumericWitnessRunner.js";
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
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";
import type { RepositoryReaderPort, ReadFileRequest } from "../ports/repositoryReaderPort.js";

const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const policy = DEFAULT_TASK_PACK_PRIMARY_POLICY;
const taskA = "Find a source-backed function that maps numeric battery charge to a reserve tier, and identify its ordered threshold comparisons and numeric return values.";
const taskB = "Discover a source-backed function that maps numeric parcel mass to a shipping band, and identify its ordered threshold comparisons and numeric return values.";
const sourceA = "export function pickReserveTier(charge: number) {\n  if (charge < 17) return 5;\n  if (charge < 48) return 9;\n  if (charge < 86) return 14;\n  return 21;\n}\n" +
  "export function monitorBattery(charge: number) { return pickReserveTier(charge); }\nexport const badge = <section />;\n";
// UTF-16 coordinates, UTF-8 digests and CRLF must not be conflated.
const sourceB = "// multilingual heading: посылка 📦\r\nexport function selectShippingBand(parcelMass: number) {\r\n  if (parcelMass < -6) { return -2; }\r\n  else if (parcelMass < 24.5) return 11;\r\n  else { return 19; }\r\n}\r\n";
let active = "NOT_STARTED", attempts = 0, sequence = 0;
const checks: string[] = [], observations: object[] = [];
type Spec = { id: string; task: string; source: string; file?: string; fault?: "snapshot" | "digest" | "missing"; onRead?: () => void };
function fixture(spec: Spec) {
  active = spec.id;
  const filePath = spec.file ?? "observations/power.tsx";
  const clock = Object.freeze({ nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) });
  const start = clock.monotonicMs(), deadline = start + 1750, abort = new AbortController(); let closed = false;
  const cancelled = () => closed || abort.signal.aborted || clock.monotonicMs() >= deadline;
  const current = () => assert.ok(!cancelled(), "preview_request_expired_or_closed");
  const files: ProjectInventoryFile[] = [{ path: filePath, name: path.posix.basename(filePath), extension: path.posix.extname(filePath), kind: "source", role: "utility",
    imports: [], exports: [], symbols: [], textHints: ["function"], contentPreview: spec.source, sizeBytes: Buffer.byteLength(spec.source), depth: 1,
    canReadText: true, isLikelyGenerated: false }];
  const inventory: ProjectInventory = { rootPath: path.resolve(`/__inert_preview_${spec.id}__`), files, totalFiles: 1, scannedFiles: 1, truncated: false, notes: [] };
  const intent = buildPureDeterministicTaskIntentFallback({ rawTask: spec.task, taskType: "review", projectTree: [filePath] });
  const canonical = prepareContextEngineShadowInput({ projectId: `preview-${spec.id}`, projectRoot: inventory.rootPath, inventory, normalizedTask: spec.task,
    createdAt: clock.nowIso(), clarificationBasis: [], structuredTargets: [], protectedScopes: [], retrievalIntent: intent,
    executionBasis: createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: intent.taskArea, plannerMode: "deterministic" }) });
  const bridge = prepareRetrievalCandidateOperations(canonical);
  assert.deepEqual(bridge.operations.map((op) => op.path), [filePath]);
  assert.ok(bridge.operations.every((op) => op.type === "read_file" && !op.questionIds.length && !op.hypothesisIds.length));
  const reads: ReadFileRequest[] = [];
  const reader: RepositoryReaderPort = {
    async readFile(query) {
      current(); const file = canonical.snapshot.files.find((f) => f.id === query.fileId); assert.ok(file);
      assert.equal(query.snapshotId, canonical.snapshot.id); assert.equal(query.path, filePath); assert.equal(query.expectedFingerprint, file.contentFingerprint);
      assert.ok(query.maxBytes >= Buffer.byteLength(spec.source)); reads.push({ ...query }); spec.onRead?.();
      if (spec.fault === "missing") throw new Error("preview_fixture_read_refused");
      const content = spec.fault === "digest" ? spec.source.replace("17", "18") : spec.source;
      return { status: "success" as const, snapshotId: spec.fault === "snapshot" ? "snapshot_stale" as ReadFileRequest["snapshotId"] : query.snapshotId,
        fileId: query.fileId, path: query.path, content, contentFingerprint: spec.fault === "digest" ? "sha256:" + sha(content) : file.contentFingerprint,
        bytesRead: Buffer.byteLength(content), startLine: 1, endLine: content.split("\n").length };
    },
    async readRange() { throw new Error("preview_range_read_not_authorized"); },
  };
  const search = createLiveRepositorySearch({ inventory: canonical.inventory, snapshot: canonical.snapshot, negativeConstraints: canonical.negativeConstraints,
    cancellation: { isCancellationRequested: cancelled }, abortSignal: abort.signal });
  sequence += 1;
  const input: InvestigationRunnerInput = { investigationId: `investigation_preview_${sequence}` as InvestigationRunnerInput["investigationId"], snapshot: canonical.snapshot,
    purpose: "implementation_context", request: { requestId: `request_preview_${sequence}` as NonNullable<InvestigationRunnerInput["request"]>["requestId"], projectId: canonical.projectId,
      task: { normalizedTask: spec.task }, snapshot: canonical.snapshot, purpose: "implementation_context", explicitTargets: [], negativeConstraints: [], budget: policy.budget },
    questions: [], claims: [], hypotheses: [], entities: [], facts: [], evidence: [], findings: [], contradictions: [], knowledgeGaps: [],
    operationCandidates: [...bridge.operations], budget: policy.budget, plannerPolicy: canonical.executionBasis.plannerPolicy, deadlineMonotonicMs: deadline };
  return { spec, input, reads, reader, current, elapsed: () => clock.monotonicMs() - start,
    options: { clock, cancellation: { isCancellationRequested: cancelled }, repositoryReader: reader, repositorySearch: search, signal: abort.signal },
    close() { closed = true; abort.abort(); } };
}
type Fixture = ReturnType<typeof fixture>;
function authority(report: OwnedNumericDiscoveryRun) {
  const result = report.investigation;
  assert.equal(result.safeToProject, false); assert.equal(report.closed, true); assert.equal(report.parserRevoked, true);
  const numeric = result.facts.filter((fact) => fact.predicate === "numeric_decision_return/1"), ids = new Set(numeric.map((f) => f.id));
  const evidence = result.evidence.filter((e) => e.factIds.some((id) => ids.has(id))), evidenceIds = new Set(evidence.map((e) => e.id));
  for (const fact of numeric) assert.ok(evidence.some((e) => e.factIds.includes(fact.id)));
  assert.ok(evidence.every((e) => e.role === "context_only" && e.claimId === undefined));
  assert.ok(result.claims.every((c) => c.derivation.inputFactIds.every((id) => !ids.has(id)) && c.supportingEvidenceIds.every((id) => !evidenceIds.has(id))));
  assert.ok(result.hypotheses.every((h) => h.supportingEvidenceIds.every((id) => !evidenceIds.has(id))));
  assert.ok(result.claims.filter((c) => c.type === "implementation_owner").every((c) => c.status !== "supported"));
  assert.ok(result.questions.every((q) => q.status !== "answered")); assert.ok(result.findings.every((f) => f.status !== "confirmed"));
  const usage = result.budgetState.usage;
  assert.ok(usage.operations <= 20 && usage.fileReads <= 8 && usage.fileBytes <= 512000 && usage.parsedFiles <= 7 && usage.relationshipHops <= 12 && usage.plannerRounds <= 10 && usage.wallTimeMs < 1500);
}
async function run(f: Fixture, alter?: (input: InvestigationRunnerInput) => void) {
  active = f.spec.id; const runner = presentation.createNumericDiscoveryPreviewRunner(f.options);
  try {
    alter?.(f.input); attempts += 1;
    const result = await runner.run(f.input, f.spec.task); f.current();
    if (result.observation) {
      authority(result.observation);
      assert.ok(result.observation.candidates.every((candidate) => !runner.isLiveCandidate(candidate)));
      observations.push({ id: f.spec.id, preview: result.preview.status, reason: result.preview.status === "unavailable" ? result.preview.reason : undefined,
        candidates: result.observation.candidates.length, parserCalls: result.observation.parserCalls, reads: f.reads.map((r) => r.path),
        stop: result.observation.investigation.stop.reason, usage: result.observation.investigation.budgetState.usage,
        closed: result.observation.closed, parserRevoked: result.observation.parserRevoked, elapsedMs: f.elapsed() });
    } else observations.push({ id: f.spec.id, preview: result.preview, reads: f.reads.length, elapsedMs: f.elapsed() });
    return { result, runner };
  } finally { f.close(); }
}
function citation(f: Fixture, value: NumericDiscoveryCitation, expected?: string) {
  const { start, end } = value.offsets, source = f.spec.source;
  assert.equal(value.offsets.unit, "utf16_code_units"); assert.equal(value.offsets.endExclusive, true);
  assert.ok(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start && end <= source.length);
  if (expected !== undefined) assert.equal(source.slice(start, end), expected);
  const position = (offset: number) => { const prefix = source.slice(0, offset), lines = prefix.split("\n"); return { line: lines.length, column: lines[lines.length - 1]!.length + 1 }; };
  const a = position(start), b = position(end);
  assert.deepEqual(value.coordinates, { unit: "one_based_utf16_columns", startLine: a.line, startColumn: a.column, endLine: b.line, endColumn: b.column, endExclusive: true });
  assert.equal(value.normalizedSpanSha256, sha(source.slice(start, end).replaceAll("\r\n", "\n")));
  assert.equal(value.source.sourceTextSha256, sha(source)); assert.equal(value.source.sourceBytes, Buffer.byteLength(source));
  const file = f.input.snapshot.files[0]!;
  assert.equal(value.source.snapshotId, f.input.snapshot.id); assert.equal(value.source.fileId, file.id); assert.equal(value.source.path, file.normalizedPath);
  assert.equal(value.source.contentFingerprint, file.contentFingerprint);
}
function positive(f: Fixture, result: presentation.NumericDiscoveryPreviewRun, expected: readonly (readonly [string, string])[], otherwise: string) {
  const preview = result.preview, report = result.observation;
  assert.ok(preview.status === "available", "preview_positive_unavailable"); assert.ok(report); authority(report);
  const objective = parseNumericDecisionDiscoveryObjective(f.spec.task); assert.ok(objective.status === "accepted");
  assert.equal(objective.objective.required.thresholdValues, "unknown"); assert.equal(objective.objective.required.outputValues, "unknown"); assert.ok(!/\d/u.test(f.spec.task));
  assert.equal(report.candidates.length, 1); const candidate = report.candidates[0]!, o = preview.observation;
  assert.equal(o.task.originalSha256, sha(f.spec.task)); assert.equal(o.task.objectiveId, objective.objective.id);
  assert.equal(o.requestId, f.input.request!.requestId); assert.equal(o.investigationId, f.input.investigationId); assert.equal(o.snapshotId, f.input.snapshot.id);
  assert.equal(o.lineage.factId, candidate.factId); assert.equal(o.lineage.parseOperationId, candidate.parseOperationId);
  assert.equal(report.parserCalls, 1); assert.equal(report.navigation?.astParses, 1); assert.equal(f.reads.length, 1);
  const read = report.investigation.operationRecords.find((r) => r.operation.id === candidate.readOperationId), parse = report.investigation.operationRecords.find((r) => r.operation.id === candidate.parseOperationId);
  assert.ok(read && parse); assert.equal(read.status, "completed"); assert.equal(parse.status, "completed");
  assert.equal(read.actualCost?.fileBytes, Buffer.byteLength(f.spec.source)); assert.equal(parse.actualCost?.fileReads, 0); assert.equal(parse.actualCost?.parsedFiles, 1);
  const commit = report.investigation.trace.find((e) => e.type === "atomic_commit" && e.operationId === parse.operation.id && e.status === "committed");
  assert.ok(commit && commit.type === "atomic_commit");
  for (const id of [candidate.factId, candidate.definitionFactId, ...candidate.discovery.contextFactIds]) {
    assert.ok(parse.producedFactIds.some((produced) => produced === id) && commit.factIds.some((fact) => fact === id));
    assert.ok(report.investigation.facts.some((fact) => fact.id === id && fact.provenance.operationId === parse.operation.id));
  }
  assert.deepEqual(o.branches.map((b) => [b.threshold, b.output]), expected); assert.equal(o.otherwise.output, otherwise);
  citation(f, o.declaration.citation);
  o.branches.forEach((branch, index) => { assert.equal(branch.ordinal, index + 1); assert.equal(branch.comparator, "<"); citation(f, branch.condition);
    citation(f, branch.thresholdCitation, expected[index]![0]); citation(f, branch.outputCitation, expected[index]![1]); });
  citation(f, o.otherwise.outputCitation, otherwise); o.relevance.context.forEach((context) => citation(f, context.citation));
  assert.equal(o.relevance.valuesProvidedByTask, false); assert.equal(preview.authority, "none"); assert.equal(preview.acceptance, "unaccepted_local_candidate");
  assert.equal(preview.owner, "not_established"); assert.equal(preview.nativeTaskAnswer, "not_established"); assert.equal(preview.safeToProject, false);
  assert.equal(preview.inspection.wholeRepositoryCoverage, "not_established"); assert.equal(preview.inspection.otherImplementations, "not_excluded");
  assert.equal(preview.inspection.uniqueness, "supported_matches_in_this_file_only"); assert.equal(preview.stopReason, report.investigation.stop.reason);
  assert.equal(preview.lifecycle, "settled_display_data_only"); assert.ok(Object.isFrozen(preview) && Object.isFrozen(o.branches) && Object.isFrozen(o.branches[0]!.condition.coordinates));
  assert.throws(() => Object.assign(preview, { authority: "native" }), TypeError);
  return preview;
}
async function main() {
  assert.equal(policy.timeoutMs, 1750); assert.equal(policy.budget.maxWallTimeMs, 1500);
  assert.deepEqual(Object.keys(presentation).sort(), ["createNumericDiscoveryPreviewRunner"]);
  const a = fixture({ id: "battery", task: taskA, source: sourceA }), ar = await run(a), pa = positive(a, ar.result, [["17", "5"], ["48", "9"], ["86", "14"]], "21");
  assert.equal(pa.observation.relevance.context.length, 3); assert.deepEqual(pa.observation.relevance.contextIdentifiers, ["monitorBattery"]);
  checks.push("positive_A_unknown_values_TSX_original_commit_and_caller_citations");
  const b = fixture({ id: "parcel", task: taskB, source: sourceB, file: "mapping/weights.ts" }), br = await run(b);
  positive(b, br.result, [["-6", "-2"], ["24.5", "11"]], "19");
  assert.notEqual(Buffer.byteLength(sourceB), sourceB.length); checks.push("positive_B_distinct_vocabulary_else_if_CRLF_UTF16_and_UTF8");
  const copied = structuredClone(ar.result.observation!.candidates[0]!);
  for (const [id, value] of [["copy", copied], ["digest", { ...copied, source: { ...copied.source, sourceTextSha256: "0".repeat(64) } }],
    ["range", { ...copied, ranges: { ...copied.ranges, otherwise: { start: 0, end: 999999 } } }], ["report", structuredClone(ar.result.observation)]] as const) {
    const f = fixture({ id: `forged_${id}`, task: taskA, source: sourceA });
    const forbiddenOptions = { ...f.options, candidate: value };
    try { assert.throws(() => presentation.createNumericDiscoveryPreviewRunner(forbiddenOptions), /numeric_admission_options/u); assert.equal(f.reads.length, 0); }
    finally { f.close(); }
  }
  assert.equal(ar.runner.isLiveCandidate(copied), false); assert.equal(ar.runner.isLiveCandidate(pa), false);
  attempts += 1; assert.equal((await ar.runner.run(a.input, taskA)).preview.status, "unavailable");
  checks.push("negative_forged_digest_range_detached_report_and_settled_reuse_have_no_mint_API");
  for (const fault of ["snapshot", "digest", "missing"] as const) {
    const n = await run(fixture({ id: `source_${fault}`, task: taskA, source: sourceA, fault })); assert.equal(n.result.preview.status, "unavailable");
    assert.equal(n.result.observation?.candidates.length ?? 0, 0);
  }
  for (const kind of ["facts", "records", "request"] as const) {
    const f = fixture({ id: `foreign_${kind}`, task: taskA, source: sourceA });
    const n = await run(f, (input) => {
      if (kind === "facts") input.facts = structuredClone(ar.result.observation!.investigation.facts);
      else if (kind === "records") Object.assign(input, { operationRecords: structuredClone(ar.result.observation!.investigation.operationRecords) });
      else input.request = { ...input.request!, snapshot: b.input.snapshot };
    });
    assert.equal(n.result.preview.status, "unavailable"); assert.equal(f.reads.length, 0);
  }
  checks.push("negative_missing_uncommitted_stale_snapshot_source_and_foreign_lineage");
  const ambiguous = sourceB + sourceB.slice(sourceB.indexOf("export")).replaceAll("selectShippingBand", "chooseShippingBand");
  const amb = await run(fixture({ id: "ambiguous", task: taskB, source: ambiguous, file: "mapping/ambiguous.ts" }));
  assert.equal(amb.result.preview.status, "unavailable"); assert.ok(amb.result.observation?.refusals.includes("ambiguous_discovery_match"));
  assert.equal(amb.result.observation?.investigation.facts.filter((f) => f.predicate === "numeric_decision_return/1").length, 2);
  const unrelated = await run(fixture({ id: "unrelated", task: taskA, source: sourceB })); assert.equal(unrelated.result.preview.status, "unavailable");
  checks.push("negative_ambiguity_and_unrelated_numeric_shape_abstain");
  for (const [id, source] of [["mutation", sourceB.replace("if (parcelMass", "parcelMass++; if (parcelMass")], ["syntax", "export function broken("]] as const) {
    const n = await run(fixture({ id, task: taskB, source })); assert.equal(n.result.preview.status, "unavailable");
    assert.equal(n.result.observation?.candidates.length ?? 0, 0);
  }
  checks.push("negative_unsupported_control_flow_and_missing_parse_fact");
  let cancelled = false;
  const rf = fixture({ id: "revoked", task: taskA, source: sourceA, onRead: () => { cancelled = true; revoked.revoke(); } });
  const revoked = presentation.createNumericDiscoveryPreviewRunner(rf.options);
  try { attempts += 1; const n = await revoked.run(rf.input, taskA); assert.equal(n.preview.status, "unavailable"); assert.equal(revoked.isLiveCandidate(copied), false); assert.ok(cancelled); }
  finally { rf.close(); }
  checks.push("lifecycle_in_read_revocation_settlement_and_no_transferable_authority");
  const ordinary = fixture({ id: "ordinary_discovery", task: taskB, source: sourceB, file: "mapping/plain.ts" });
  try {
    const runner = createOwnedNumericDecisionDiscoveryRunner(ordinary.options); attempts += 1;
    const report = await runner.run(ordinary.input, taskB); assert.equal(report.candidates.length, 1); assert.ok(!("preview" in report)); authority(report);
  } finally { ordinary.close(); }
  const df = fixture({ id: "default", task: taskB, source: sourceB, file: "mapping/default.ts" });
  try {
    const runner = createProductionInvestigationRunner({ clock: df.options.clock, cancellation: df.options.cancellation, repositoryReader: df.reader,
      repositorySearch: df.options.repositorySearch, extractors: [createTypeScriptJavaScriptFactExtractor(df.options.clock), createManifestFactExtractor(df.options.clock)] });
    attempts += 1; const result = await runner.run(df.input); df.current(); assert.ok(!("preview" in result));
    assert.ok(!result.facts.some((f) => f.predicate === "numeric_decision_return/1")); assert.equal(result.safeToProject, false);
  } finally { df.close(); }
  checks.push("compatibility_ordinary_discovery_no_preview_default_registry_isolation");
  checks.push("coverage_local_observation_does_not_claim_repository_uniqueness_native_authority_unchanged");
  const receipt = { profile: "numeric_discovery_preview_test/1", checks, attempts, observations, example: pa,
    authority: "none", safeToProject: false, requestDeadlineMs: 1750, runnerWallTimeMs: 1500 };
  const line = "NUMERIC_DISCOVERY_PREVIEW_RECEIPT " + JSON.stringify(receipt) + "\n";
  assert.ok(Buffer.byteLength(line, "utf8") <= 65536); process.stdout.write(line); process.stdout.write("numeric_discovery_preview_complete\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv.includes("--separately-authorized-numeric-discovery-preview-test")) { process.stderr.write("numeric_discovery_preview_not_authorized\n"); process.exitCode = 1; }
  else main().catch((error: unknown) => {
    const diagnostic = { case: active, attempts, checks, error: error instanceof Error ? { name: error.name, message: error.message.slice(0, 512),
      frame: error.stack?.split("\n").map((line) => line.match(/numericDiscoveryPreview\.smoke\.ts:\d+:\d+/u)?.[0]).find(Boolean) ?? "NOT_OBSERVED" } : { kind: "non_error" } };
    const line = "NUMERIC_DISCOVERY_PREVIEW_FAILURE " + JSON.stringify(diagnostic) + "\n";
    process.stderr.write(Buffer.byteLength(line, "utf8") <= 4096 ? line : 'NUMERIC_DISCOVERY_PREVIEW_FAILURE {"kind":"diagnostic_limit"}\n'); process.exitCode = 1;
  });
}
