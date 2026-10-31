import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { createOwnedNumericContinuationRunner } from "../adapters/extraction/optInNumericGuardExtractor.js";
import { createLiveRepositorySearch } from "../adapters/liveShadow/liveRepositorySearch.js";
import { prepareContextEngineShadowInput } from "../shadow/shadowInputPreparation.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { prepareRetrievalCandidateOperations } from "../application/retrievalCandidateOperationBridge.js";
import { resolveExplicitRelativeImport } from "../application/deterministicInvestigationPlanner.js";
import { parseTaskBehaviorObjective } from "../application/taskBehaviorObjective.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { buildPureDeterministicTaskIntentFallback } from "../../ollama/taskIntentFallbackPure.js";
import type { InvestigationRunnerInput, InvestigationRunnerResult } from "../application/investigationRunnerTypes.js";
import type { OwnedNumericWitnessRun } from "../assembly/ownedNumericWitnessRunner.js";
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";
import type { RepositoryReaderPort, ReadFileRequest } from "../ports/repositoryReaderPort.js";
import type { RepositorySearchPort, SearchResult, TextSearchQuery } from "../ports/repositorySearchPort.js";
import type { FactRecord } from "../contracts/index.js";

type Scenario = Readonly<{ id: "A" | "B" | "C" | "D"; task: string; anchor: string;
  sources: readonly Readonly<{ path: string; text: string }>[]; expected: "navigation" | "semantic_abstention" | "snapshot_abstention" }>;
const scenarios: readonly Scenario[] = [
  { id: "A", task: "Find a local function that returns true when its finite-number argument is less than 14 and false otherwise.",
    anchor: "modules/humidity.js", expected: "navigation", sources: [
      { path: "modules/humidity.js", text: 'import "./palette.mjs";\nexport function soften(reading) { if (reading < 14) { return true; } return false; }\n' },
      { path: "modules/palette.mjs", text: 'export const shade = "mist";\n' },
    ] },
  { id: "B", task: "Find a local function that returns false when its finite-number argument is less than -3 and true otherwise.",
    anchor: "packages/sensors/policy/frost.ts", expected: "navigation", sources: [
      { path: "packages/sensors/policy/frost.ts", text: 'import "../shared/./scales.ts";\nexport function restrict(celsius: number): boolean { if (celsius < -3) return false; return true; }\n' },
      { path: "packages/sensors/shared/scales.ts", text: 'export const unitLabel = "celsius";\n' },
    ] },
  { id: "C", task: "Find a local function that returns true when its finite-number argument is less than 20 and false otherwise.",
    anchor: "rules/tickets/queue.mts", expected: "semantic_abstention", sources: [
      { path: "rules/tickets/queue.mts", text: 'import "../notes.ts";\nexport function permitBatch(size: number): boolean { if (size < 21) return true; return false; }\n' },
      { path: "rules/notes.ts", text: 'export const noteKind = "queue";\n' },
    ] },
  { id: "D", task: "Find a local function that returns false when its finite-number argument is less than 2.5 and true otherwise.",
    anchor: "pipeline/guards/window.mjs", expected: "snapshot_abstention", sources: [
      { path: "pipeline/guards/window.mjs", text: 'import "../absent/relay.mjs";\nexport function withinBand(pressure) { if (pressure < 2.5) return false; return true; }\n' },
      { path: "pipeline/catalog/labels.ts", text: 'export const caption = "boundary";\n' },
    ] },
];
const policy = DEFAULT_TASK_PACK_PRIMARY_POLICY;
const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
function observedThreshold(fact: FactRecord) {
  const value = fact.kind === "fact" && fact.object.type === "json" ? fact.object.value : null;
  return value !== null && typeof value === "object" && !Array.isArray(value) && typeof value.threshold === "string" ? value.threshold : null;
}
type SearchCall = { sequence: number; method: keyof RepositorySearchPort; snapshotId: string; querySha256: string;
  limit: number; status: "pending" | "completed" | "rejected"; returnedLeadCount: number | null;
  leads: { snapshotId: string; path: string; entityId: string | null; source: SearchResult["source"] | null }[] };

function fixture(scenario: Scenario) {
  const clock = Object.freeze({ nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) });
  const started = clock.monotonicMs(), deadline = started + policy.timeoutMs, abort = new AbortController();
  let closed = false, observationOverflow = false, leadCount = 0;
  const cancelled = () => closed || abort.signal.aborted || clock.monotonicMs() >= deadline;
  const current = () => assert.ok(!cancelled(), "generalization_request_closed_or_expired");
  const texts = new Map(scenario.sources.map((source) => [source.path, source.text]));
  const files: ProjectInventoryFile[] = scenario.sources.map((source) => ({ path: source.path, name: path.posix.basename(source.path),
    extension: path.posix.extname(source.path), kind: "source", role: source.path === scenario.anchor ? "utility" : "unknown",
    imports: [], exports: [], symbols: [], textHints: source.path === scenario.anchor ? ["function"] : [],
    contentPreview: source.text, sizeBytes: Buffer.byteLength(source.text, "utf8"), depth: source.path.split("/").length - 1,
    canReadText: true, isLikelyGenerated: false }));
  const inventory: ProjectInventory = { rootPath: path.resolve(`/__inert_s8d_${scenario.id}__`), files,
    totalFiles: files.length, scannedFiles: files.length, truncated: false, notes: [] };
  const intent = buildPureDeterministicTaskIntentFallback({ rawTask: scenario.task, taskType: "review", projectTree: files.map((file) => file.path) });
  const canonical = prepareContextEngineShadowInput({ projectId: `s8d-independent-${scenario.id}`, projectRoot: inventory.rootPath, inventory,
    normalizedTask: scenario.task, createdAt: clock.nowIso(), clarificationBasis: [], structuredTargets: [], protectedScopes: [], retrievalIntent: intent,
    executionBasis: createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: intent.taskArea, plannerMode: "deterministic" }) });
  const bridge = prepareRetrievalCandidateOperations(canonical);
  assert.deepEqual(bridge.operations.map((op) => op.path), [scenario.anchor], "only_genuine_anchor_bridge_not_injected_followup");
  assert.ok(bridge.operations.every((op) => op.type === "read_file" && !op.questionIds.length && !op.hypothesisIds.length));
  const reads: { request: ReadFileRequest; bytes: number; sourceSha256: string }[] = [];
  const reader: RepositoryReaderPort = {
    async readFile(query) {
      current();
      const descriptor = canonical.snapshot.files.find((file) => file.id === query.fileId);
      assert.ok(descriptor, "reader_current_file_identity");
      assert.equal(query.snapshotId, canonical.snapshot.id); assert.equal(query.path, descriptor.normalizedPath);
      assert.equal(query.expectedFingerprint, descriptor.contentFingerprint);
      const content = texts.get(descriptor.normalizedPath); assert.equal(typeof content, "string"); assert.ok(content !== undefined);
      const bytes = Buffer.byteLength(content, "utf8"); assert.ok(query.maxBytes >= bytes);
      reads.push({ request: { ...query }, bytes, sourceSha256: sha(content) });
      return { status: "success" as const, snapshotId: query.snapshotId, fileId: query.fileId, path: query.path,
        content, contentFingerprint: descriptor.contentFingerprint, bytesRead: bytes, startLine: 1, endLine: content.split("\n").length };
    },
    async readRange() { throw new Error("generalization_range_not_authorized"); },
  };
  const genuineSearch = createLiveRepositorySearch({ inventory: canonical.inventory, snapshot: canonical.snapshot,
    negativeConstraints: canonical.negativeConstraints, cancellation: { isCancellationRequested: cancelled }, abortSignal: abort.signal });
  const calls: SearchCall[] = [];
  function observe(method: keyof RepositorySearchPort, query: TextSearchQuery, original: Promise<SearchResult[]>): Promise<SearchResult[]> {
    if (calls.length >= 20) { observationOverflow = true; return original; }
    const event: SearchCall = { sequence: calls.length, method, snapshotId: query.snapshotId, querySha256: sha(query.query),
      limit: query.limit, status: "pending", returnedLeadCount: null, leads: [] };
    calls.push(event);
    // Primitive observation only: the same genuine promise/results are returned.
    void original.then((leads) => {
      event.status = "completed"; event.returnedLeadCount = leads.length;
      for (const lead of leads) {
        if (leadCount >= 32) { observationOverflow = true; break; }
        leadCount += 1;
        event.leads.push({ snapshotId: lead.snapshotId, path: lead.path, entityId: lead.entityId ?? null, source: lead.source ?? null });
      }
    }, () => { event.status = "rejected"; });
    return original;
  }
  const search: RepositorySearchPort = {
    searchPaths(query) { return observe("searchPaths", query, genuineSearch.searchPaths(query)); },
    searchText(query) { return observe("searchText", query, genuineSearch.searchText(query)); },
    searchSymbols(query) { return observe("searchSymbols", query, genuineSearch.searchSymbols(query)); },
  };
  const input: InvestigationRunnerInput = {
    investigationId: `investigation_generalization_${scenario.id}` as InvestigationRunnerInput["investigationId"],
    snapshot: canonical.snapshot, purpose: "implementation_context", request: {
      requestId: `request_generalization_${scenario.id}` as NonNullable<InvestigationRunnerInput["request"]>["requestId"],
      projectId: canonical.projectId, task: { normalizedTask: scenario.task }, snapshot: canonical.snapshot, purpose: "implementation_context",
      explicitTargets: [], negativeConstraints: [], budget: policy.budget },
    questions: [], claims: [], hypotheses: [], facts: [], entities: [], evidence: [], findings: [], contradictions: [], knowledgeGaps: [],
    operationCandidates: [...bridge.operations], budget: policy.budget, plannerPolicy: canonical.executionBasis.plannerPolicy, deadlineMonotonicMs: deadline,
  };
  return { canonical, bridge, input, reader, reads, calls, current, started,
    elapsed: () => clock.monotonicMs() - started, observationComplete: () => !observationOverflow && calls.every((call) => call.status === "completed"),
    options: { clock, cancellation: { isCancellationRequested: cancelled }, repositoryReader: reader, repositorySearch: search, signal: abort.signal },
    close() { closed = true; abort.abort(); } };
}
function summarize(scenario: Scenario, f: ReturnType<typeof fixture>, report: OwnedNumericWitnessRun, elapsedMs: number) {
  const result = report.investigation;
  const objective = parseTaskBehaviorObjective(scenario.task); assert.ok(objective.status === "accepted");
  const records = result.operationRecords.map((record) => ({ id: record.operation.id, type: record.operation.type,
    path: "path" in record.operation ? record.operation.path : null, querySha256: "query" in record.operation ? sha(record.operation.query) : null,
    questionIds: record.operation.questionIds, hypothesisIds: record.operation.hypothesisIds, status: record.status,
    actualCost: record.actualCost ?? null, producedFactIds: record.producedFactIds }));
  return { id: scenario.id, outcome: "NOT_EVALUATED" as "NOT_EVALUATED" | "PASS" | "EXPECTED_ABSTENTION" | "FAIL",
    expected: scenario.expected, requestId: f.input.request!.requestId, investigationId: f.input.investigationId, snapshotId: result.snapshotId,
    objective: { profile: objective.objective.profile, id: objective.objective.id, originalSha256: objective.objective.originalRequestSha256,
      normalizedSha256: objective.objective.normalizedRequestSha256, semantics: objective.objective.semantics },
    inventory: f.canonical.snapshot.files.map((file) => ({ id: file.id, snapshotId: file.snapshotId, path: file.normalizedPath,
      bytes: file.sizeBytes, fingerprint: file.contentFingerprint, actualSourceSha256: sha(scenario.sources.find((source) => source.path === file.normalizedPath)!.text) })),
    metadataProfile: "truthful_function_hint_on_anchor;empty_imports_symbols_exports;actual_contentPreview;not_blind_search",
    searchCalls: f.calls, searchObservationComplete: f.observationComplete(),
    physicalReads: f.reads.map((read) => ({ fileId: read.request.fileId, snapshotId: read.request.snapshotId, path: read.request.path,
      fingerprint: read.request.expectedFingerprint, bytes: read.bytes, sha256: read.sourceSha256 })),
    parserCalls: report.parserCalls, navigation: report.navigation,
    candidates: report.candidates.map((candidate) => ({ objectiveId: candidate.objectiveId, requestId: candidate.requestId,
      investigationId: candidate.investigationId, source: candidate.source, producer: candidate.producer, parser: candidate.parser,
      factId: candidate.factId, definitionFactId: candidate.definitionFactId, readOperationId: candidate.readOperationId,
      parseOperationId: candidate.parseOperationId, questionIds: candidate.questionIds, hypothesisIds: candidate.hypothesisIds,
      acceptance: candidate.acceptance, authority: candidate.authority, owner: candidate.owner })),
    numericFacts: result.facts.filter((fact) => fact.predicate === "numeric_guard_return/1").map((fact) => ({ id: fact.id, source: fact.source,
      operationId: fact.provenance.operationId, extractorId: fact.provenance.extractorId,
      threshold: observedThreshold(fact) })),
    imports: result.facts.filter((fact) => fact.kind === "relation" && fact.predicate === "imports").map((fact) => ({ id: fact.id,
      source: fact.source, operationId: fact.provenance.operationId, extractorId: fact.provenance.extractorId,
      specifier: fact.kind === "relation" ? fact.object.attributes?.moduleSpecifier ?? null : null })),
    selected: result.trace.filter((event) => event.type === "operation_selected"),
    proposals: result.trace.filter((event) => event.type === "planner_proposal_synthesized"),
    commits: result.trace.filter((event) => event.type === "atomic_commit"), operationRecords: records,
    usage: result.budgetState.usage, stopReason: result.stop.reason, coverage: result.coverage,
    authority: { safeToProject: result.safeToProject, evidenceRoles: [...new Set(result.evidence.map((evidence) => evidence.role))],
      answeredQuestions: result.questions.filter((question) => question.status === "answered").length,
      supportedHypotheses: result.hypotheses.filter((hypothesis) => hypothesis.status === "supported").length,
      confirmedFindings: result.findings.filter((finding) => finding.status === "confirmed").length },
    refusals: report.refusals, timing: { requestElapsedMs: elapsedMs, runnerRecordedWallTimeMs: result.budgetState.usage.wallTimeMs,
      requestDeadlineMs: policy.timeoutMs, runnerWallTimeBudgetMs: policy.budget.maxWallTimeMs },
    closed: report.closed, parserRevoked: report.parserRevoked };
}
type Observation = ReturnType<typeof summarize>;
const observations: Observation[] = [];
let activeScenario: Scenario["id"] | "NOT_STARTED" = "NOT_STARTED";
let pending: Observation | undefined;
function emitObservation(observation: Observation) {
  const line = "NUMERIC_NAVIGATION_GENERALIZATION_SCENARIO " + JSON.stringify(observation) + "\n";
  assert.ok(Buffer.byteLength(line, "utf8") <= 65536, "bounded_generalization_observation");
  process.stdout.write(line);
}
function verify(scenario: Scenario, f: ReturnType<typeof fixture>, report: OwnedNumericWitnessRun) {
  const result = report.investigation, snapshot = f.canonical.snapshot;
  assert.equal(result.snapshotId, snapshot.id); assert.equal(result.investigationId, f.input.investigationId);
  assert.ok(f.observationComplete(), "complete_genuine_search_observation");
  const anchor = snapshot.files.find((file) => file.normalizedPath === scenario.anchor)!; assert.ok(anchor);
  const sourceReads = result.operationRecords.filter((record) => record.operation.type === "read_file" && record.operation.path === scenario.anchor);
  const sourceParses = result.operationRecords.filter((record) => record.operation.type === "parse_file" && record.operation.path === scenario.anchor);
  assert.equal(sourceReads.length, 1); assert.equal(sourceParses.length, 1);
  const read = sourceReads[0]!, parse = sourceParses[0]!;
  assert.equal(read.status, "completed"); assert.equal(parse.status, "completed");
  assert.equal(read.actualCost?.fileBytes, anchor.sizeBytes); assert.ok(parse.actualCost);
  assert.equal(parse.actualCost.fileBytes, 0); assert.equal(parse.actualCost.fileReads, 0);
  assert.ok(result.operationRecords.indexOf(read) < result.operationRecords.indexOf(parse));
  const numeric = result.facts.filter((fact) => fact.predicate === "numeric_guard_return/1" && fact.provenance.operationId === parse.operation.id);
  assert.equal(numeric.length, 1, "actual_numeric_observation_even_in_semantic_negative");
  assert.ok(parse.producedFactIds.includes(numeric[0]!.id));
  const importFacts = result.facts.filter((fact) => fact.kind === "relation" && fact.predicate === "imports" && fact.provenance.operationId === parse.operation.id);
  assert.equal(importFacts.length, 1); const relation = importFacts[0]!; assert.ok(relation.kind === "relation");
  assert.ok(parse.producedFactIds.includes(relation.id));
  const specifier = relation.object.attributes?.moduleSpecifier; assert.ok(typeof specifier === "string");
  const target = resolveExplicitRelativeImport(scenario.anchor, specifier, snapshot.files);
  assert.ok(result.trace.some((event) => event.type === "atomic_commit" && event.operationId === parse.operation.id && event.status === "committed"));
  const methodByType = { search_text: "searchText", search_paths: "searchPaths", search_symbols: "searchSymbols" } as const;
  let genuineSourceSearches = 0;
  for (const record of result.operationRecords) {
    const op = record.operation;
    if (op.type !== "search_text" && op.type !== "search_paths" && op.type !== "search_symbols") continue;
    assert.equal(record.status, "completed");
    const matches = f.calls.filter((call) => call.method === methodByType[op.type] && call.querySha256 === sha(op.query) && call.snapshotId === snapshot.id);
    assert.equal(matches.length, 1, "unique_actual_search_call_operation_correlation");
    assert.equal(matches[0]!.status, "completed");
    if (matches[0]!.leads.some((lead) => lead.path === anchor.normalizedPath && lead.entityId === anchor.id && lead.snapshotId === snapshot.id)) genuineSourceSearches += 1;
  }
  assert.ok(genuineSourceSearches >= 1, "real_search_returned_current_anchor");
  const navigation = result.trace.filter((event) => event.type === "planner_proposal_synthesized" && event.source === "numeric_navigation");
  if (scenario.expected === "navigation") {
    assert.ok(target && target.id !== anchor.id); assert.equal(report.candidates.length, 1);
    const candidate = report.candidates[0]!;
    assert.equal(candidate.requestId, f.input.request!.requestId); assert.equal(candidate.investigationId, f.input.investigationId);
    assert.equal(candidate.snapshotId, snapshot.id); assert.equal(candidate.source.fileId, anchor.id);
    assert.equal(candidate.source.sourceTextSha256, sha(scenario.sources.find((source) => source.path === scenario.anchor)!.text));
    assert.equal(candidate.readOperationId, read.operation.id); assert.equal(candidate.parseOperationId, parse.operation.id);
    assert.ok(parse.producedFactIds.some((id) => id === candidate.factId)); assert.ok(parse.producedFactIds.some((id) => id === candidate.definitionFactId));
    assert.equal(navigation.length, 1); const proposal = navigation[0]!; assert.ok(proposal.type === "planner_proposal_synthesized");
    assert.equal(proposal.operationType, "read_file");
    const selected = result.trace.find((event) => event.type === "operation_selected" && event.operationId === proposal.operationId);
    assert.ok(selected);
    const completed = result.operationRecords.find((record) => record.operation.id === proposal.operationId)!; assert.ok(completed);
    assert.ok(completed.operation.type === "read_file"); assert.equal(completed.operation.path, target.normalizedPath); assert.equal(completed.status, "completed");
    assert.equal(completed.actualCost?.fileBytes, target.sizeBytes);
    const committedIndex = result.trace.findIndex((event) => event.type === "atomic_commit" && event.status === "committed" && event.operationId === parse.operation.id);
    assert.ok(committedIndex >= 0 && result.trace.indexOf(proposal) > committedIndex && result.trace.indexOf(selected) > committedIndex);
    assert.ok(!f.bridge.operations.some((op) => op.path === target.normalizedPath));
    assert.equal(f.reads.length, 2); assert.equal(report.parserCalls, 2); assert.equal(report.navigation?.astParses, 2);
  } else {
    assert.equal(navigation.length, 0, "no_witness_driven_continuation_on_negative");
    assert.equal(report.navigation?.projections, 0);
    if (scenario.expected === "semantic_abstention") {
      assert.ok(target, "semantic_negative_has_a_legitimate_current_import"); assert.equal(report.candidates.length, 0);
      assert.equal(observedThreshold(numeric[0]!), "21");
      assert.ok(report.refusals.includes("no_unique_semantic_match"));
    } else { assert.equal(target, undefined, "source_import_not_in_snapshot"); assert.equal(report.candidates.length, 1); }
  }
  for (const candidate of report.candidates) {
    assert.equal(candidate.authority, "none"); assert.equal(candidate.acceptance, "unaccepted_local_candidate"); assert.equal(candidate.owner, "not_established");
  }
  assert.ok(f.reads.every((event) => snapshot.files.some((file) => file.id === event.request.fileId && file.normalizedPath === event.request.path)));
  assert.equal(new Set(f.reads.map((event) => event.request.fileId)).size, f.reads.length, "no_repeated_physical_read");
  const completedParses = result.operationRecords.filter((record) => record.operation.type === "parse_file" && record.status === "completed");
  assert.equal(new Set(completedParses.map((record) => record.operation.type === "parse_file" ? record.operation.path : "")).size, completedParses.length);
  assert.equal(report.parserCalls, completedParses.length); assert.equal(report.navigation?.astParses, report.parserCalls);
  assert.equal(result.budgetState.usage.fileReads, f.reads.length);
  assert.equal(result.budgetState.usage.fileBytes, f.reads.reduce((bytes, event) => bytes + event.bytes, 0));
  const usage = result.budgetState.usage;
  assert.ok(usage.operations <= 20 && usage.fileReads <= 8 && usage.fileBytes <= 512000 && usage.parsedFiles <= 7 && usage.relationshipHops <= 12 && usage.plannerRounds <= 10);
  assert.ok(usage.wallTimeMs < 1500); assert.equal(result.safeToProject, false);
  assert.ok(result.evidence.every((evidence) => evidence.role === "context_only" && evidence.claimId === undefined));
  assert.ok(result.questions.every((question) => question.status !== "answered"));
  assert.ok(result.hypotheses.every((hypothesis) => hypothesis.status !== "supported"));
  assert.ok(result.findings.every((finding) => finding.status !== "confirmed"));
  assert.equal(report.closed, true); assert.equal(report.parserRevoked, true);
}
async function main() {
  assert.equal(policy.timeoutMs, 1750);
  assert.deepEqual(policy.budget, { maxOperations: 20, maxFileReads: 8, maxFileBytes: 512000, maxParsedFiles: 7,
    maxRelationshipHops: 12, maxWallTimeMs: 1500, maxPlannerRounds: 10, maxConcurrentOperations: 1 });
  const snapshots = new Set<string>(), requests = new Set<string>(), investigations = new Set<string>(), fileIds = new Set<string>();
  for (const scenario of scenarios) {
    activeScenario = scenario.id; pending = undefined;
    const f = fixture(scenario), runner = createOwnedNumericContinuationRunner(f.options);
    try {
      assert.ok(!snapshots.has(f.canonical.snapshot.id)); snapshots.add(f.canonical.snapshot.id);
      assert.ok(!requests.has(f.input.request!.requestId)); requests.add(f.input.request!.requestId);
      assert.ok(!investigations.has(f.input.investigationId)); investigations.add(f.input.investigationId);
      for (const file of f.canonical.snapshot.files) { assert.ok(!fileIds.has(file.id)); fileIds.add(file.id); }
      const report = await runner.run(f.input, scenario.task);
      f.current(); const elapsedMs = f.elapsed(); assert.ok(elapsedMs < 1750);
      pending = summarize(scenario, f, report, elapsedMs);
      verify(scenario, f, report);
      assert.ok(report.candidates.every((candidate) => !runner.isLiveCandidate(candidate)), "no_post_settlement_candidate_authority");
      f.close();
      await assert.rejects(f.reader.readFile(f.reads[0]!.request), /generalization_request_closed_or_expired/u);
      pending.outcome = scenario.expected === "navigation" ? "PASS" : "EXPECTED_ABSTENTION";
      emitObservation(pending); observations.push(pending); pending = undefined;
    } finally { f.close(); }
  }
  assert.equal(observations.length, 4); assert.equal(snapshots.size, 4); assert.equal(requests.size, 4); assert.equal(fileIds.size, 8);
  process.stdout.write("NUMERIC_NAVIGATION_GENERALIZATION_RECEIPT " + JSON.stringify({ profile: "numeric_navigation_generalization/1",
    scenarios: observations.map((observation) => ({ id: observation.id, outcome: observation.outcome, snapshotId: observation.snapshotId,
      requestId: observation.requestId, investigationId: observation.investigationId, objectiveId: observation.objective.id })),
    completedScenarios: 4, runnerInvocations: 4, retries: 0, independentSnapshots: 4, independentSourceIdentities: 8 }) + "\n");
  process.stdout.write("numeric_navigation_generalization_complete 4/4\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv.includes("--separately-authorized-numeric-navigation-generalization-test")) {
    process.stderr.write("numeric_navigation_generalization_not_authorized\n"); process.exitCode = 1;
  } else main().catch((reason: unknown) => {
    if (pending) {
      pending.outcome = "FAIL";
      try { emitObservation(pending); } catch { process.stdout.write('NUMERIC_NAVIGATION_GENERALIZATION_OBSERVATION_UNAVAILABLE {"kind":"diagnostic_limit"}\n'); }
    }
    const error = reason instanceof Error ? { name: reason.name, message: reason.message.slice(0, 720),
      frames: (reason.stack ?? "").split("\n").slice(1, 5).map((frame) => frame.slice(0, 180)) } : { kind: "non_error", type: typeof reason };
    const line = "NUMERIC_NAVIGATION_GENERALIZATION_FAILURE " + JSON.stringify({ scenario: activeScenario, completedScenarios: observations.length, error }) + "\n";
    process.stderr.write(Buffer.byteLength(line, "utf8") <= 4096 ? line : 'NUMERIC_NAVIGATION_GENERALIZATION_FAILURE {"kind":"diagnostic_limit"}\n');
    process.exitCode = 1;
  });
}
