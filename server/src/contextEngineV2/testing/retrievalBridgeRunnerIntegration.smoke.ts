import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { createProductionInvestigationRunner } from "../assembly/productionInvestigationRunner.js";
import { createLiveRepositorySearch } from "../adapters/liveShadow/liveRepositorySearch.js";
import { prepareRetrievalCandidateOperations } from "../application/retrievalCandidateOperationBridge.js";
import { InvestigationRunnerError } from "../application/investigationRunnerTypes.js";
import { prepareContextEngineShadowInput, isPreparedContextEngineShadowInput,
  assertContextEngineShadowInputEquivalent } from "../shadow/shadowInputPreparation.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { pathMatchesNegativeConstraints } from "../domain/negativeConstraintMatcher.js";
import { isSecretLikePath } from "../../selection/safetyPolicy.js";
import type { InvestigationRunnerInput, InvestigationRunnerResult } from "../application/investigationRunnerTypes.js";
import type { ReadFileRequest, ReadRangeRequest, RepositoryReaderPort, RepositoryReadFailure } from "../ports/repositoryReaderPort.js";
import type { RepositorySearchPort, TextSearchQuery } from "../ports/repositorySearchPort.js";
import type { FactExtractorPort, ExtractorInput } from "../ports/factExtractorPort.js";
import type { ClockPort } from "../ports/clockPort.js";
import type { TaskIntentAnalysis } from "../../ollama/taskIntentAnalyzer.js";
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";

// Fixed, non-sensitive DATA only at import. These files are never written or run.
// Sparse, truthful fixture metadata is not claimed to be real scanner output.
// All four scenarios are NOT_RUN. Future whole-smoke approval must cover at most
// three genuine Runner attempts (positive, no-basis, corrupt-response control).
const TASK = "Inspect arithmetic behavior.";
const FILES = [
  { path: "lib/unit.ts", text: "export function arithmetic(value: number) { return value + 1; }\n", symbols: ["arithmetic"], bytes: 64,
    byteDigest: "sha256:5d721ba8f88c0242c3ab6566034f4970e5e6238b6ba9c12016edb6166ecb6518" },
  { path: "lib/other.js", text: "export const marker = 0;\n", symbols: ["marker"], bytes: 25,
    byteDigest: "sha256:473ce630b382249254e469cbc925ba8f5f4924da060be15e7cfc2c4f9c40c3c7" },
] as const;
const EXTRACTOR_ID = "typescript-javascript-fact-extractor";
const COST_KEYS = ["operations", "fileReads", "fileBytes", "parsedFiles", "relationshipHops", "plannerRounds", "wallTimeMs"] as const;
type Mode = "positive" | "no_basis" | "wrong_response_fingerprint";
const digest = (bytes: string | Buffer): string => "sha256:" + createHash("sha256").update(bytes).digest("hex");

function fixture(basis = true, restriction: "none" | "excluded" | "restricted" | "semantic" | "secret" = "none") {
  const inventory: ProjectInventory = {
    rootPath: path.resolve("/__inert_bridge_runner_fixture__"), totalFiles: FILES.length,
    scannedFiles: FILES.length, truncated: false, notes: [],
    files: FILES.map((f, index): ProjectInventoryFile => ({
      path: restriction === "secret" && index === 0 ? "secrets/unit.ts" : f.path,
      name: path.posix.basename(f.path),
      extension: path.posix.extname(f.path), kind: "source", role: "utility", imports: [],
      exports: [...f.symbols], symbols: [...f.symbols], textHints: [],
      sizeBytes: Buffer.byteLength(f.text, "utf8"), depth: 1, contentPreview: f.text,
      canReadText: restriction !== "restricted" || index !== 0,
      isLikelyGenerated: restriction === "restricted" && index === 1 })),
  };
  const intent: TaskIntentAnalysis = { taskArea: "backend", intentTags: [], domainTerms: [], mentionedEntities: [],
    fileRoleHints: [], recommendedSearchTerms: ["arithmetic"], riskLevel: "low", confidence: 0.8, notes: [],
    structuredIntent: { schemaVersion: 1, primaryTargets: [], positiveActions: [], protectedScopes: [],
      allowedEditScope: "unknown", needsStyles: null, needsBackend: null, ambiguities: [], modelNotes: [] },
    taskUnderstanding: { schemaVersion: 1, goal: TASK, action: "unknown", targetHints: [], requestedChanges: [TASK],
      constraints: [], interpretationRisk: "objective", changeDefinition: "bounded", explicitValues: [],
      missingInformation: [], readiness: "ready", canProceed: true, clarificationQuestion: null,
      confidence: 0.8, source: "fallback", reviewStatus: "not_required", reasons: [] }, source: "fallback", durationMs: 0 };
  const input = { projectId: "inert-bridge-runner", projectRoot: inventory.rootPath, inventory,
    normalizedTask: TASK, clarificationBasis: [], structuredTargets: [],
    protectedScopes: restriction === "excluded" ? [FILES[0].path] : restriction === "semantic" ? ["preserve storage behavior"] : [],
    executionBasis: createContextEngineShadowExecutionBasis({ policy: DEFAULT_TASK_PACK_PRIMARY_POLICY,
      requestedTaskType: "review", effectiveTaskArea: "backend", plannerMode: "deterministic" }),
    createdAt: new Date().toISOString(), ...(basis ? { retrievalIntent: intent } : {}) };
  const canonical = prepareContextEngineShadowInput(input);
  assert.ok(isPreparedContextEngineShadowInput(canonical));
  assertContextEngineShadowInputEquivalent(canonical);
  assert.deepEqual(canonical.explicitTargets, []);
  assert.deepEqual(canonical.executionBasis.policy, DEFAULT_TASK_PACK_PRIMARY_POLICY);
  assert.equal(canonical.executionBasis.plannerPolicy.maxOperationsPerRound, 1);
  return { canonical, intent, inventory };
}

function admissionCases(): void {
  const f = fixture(), proposals = prepareRetrievalCandidateOperations(f.canonical);
  assert.ok(f.canonical.retrievalBasis && proposals.operations.length > 0);
  assert.ok(proposals.operations.every((o) => o.type === "read_file" && !o.questionIds.length && !o.hypothesisIds.length));
  assert.throws(() => prepareRetrievalCandidateOperations({ ...f.canonical }));
  assert.throws(() => prepareRetrievalCandidateOperations(structuredClone(f.canonical)));
  f.intent.domainTerms.push("stale");
  assert.throws(() => prepareRetrievalCandidateOperations(f.canonical));
  const foreign = fixture();
  const descriptor = foreign.canonical.snapshot.files[0]!;
  descriptor.id = "foreign" as typeof descriptor.id;
  assert.throws(() => prepareRetrievalCandidateOperations(foreign.canonical));
  for (const restriction of ["excluded", "restricted", "semantic", "secret"] as const) {
    assert.deepEqual(prepareRetrievalCandidateOperations(fixture(true, restriction).canonical).operations, []);
  }
}

async function attempt(mode: Mode) {
  const clock: ClockPort = Object.freeze({ nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) });
  const started = clock.monotonicMs(), deadline = started + DEFAULT_TASK_PACK_PRIMARY_POLICY.timeoutMs;
  const { canonical } = fixture(mode !== "no_basis");
  const proposals = prepareRetrievalCandidateOperations(canonical); // Owns the one genuine M2A call.
  const proposedIds = new Set(proposals.operations.map((o) => o.id));
  const abort = new AbortController();
  let closed = false, deadlineExpired = false, engineInvoked = false, runnerPromiseSettled = false;
  let result: InvestigationRunnerResult | undefined, failureCode: string | null = null, stage = "ram_admission";
  let extractorIdentity: { id: string; version: string } | null = null;
  let genuine: FactExtractorPort | undefined, runner: ReturnType<typeof createProductionInvestigationRunner> | undefined;
  // Byte buffers and their SHA-256s never leave this request-local closure.
  const rows = FILES.map((f) => {
    const bytes = Buffer.from(f.text, "utf8"), descriptor = canonical.snapshot.files.find((d) => d.normalizedPath === f.path);
    assert.equal(bytes.length, f.bytes); assert.equal(digest(bytes), f.byteDigest);
    assert.ok(descriptor && descriptor.snapshotId === canonical.snapshot.id && descriptor.path === f.path);
    assert.equal(descriptor.sizeBytes, bytes.length);
    assert.equal(bytes.toString("utf8"), f.text);
    return { descriptor, bytes, byteDigest: f.byteDigest };
  });
  assert.equal(rows.length, canonical.snapshot.files.length);
  const rowFor = (p: string) => rows.find((r) => r.descriptor.normalizedPath === p);
  const reads: Array<{ snapshotId: string; fileId: string; path: string; byteDigest: string; bytes: number;
    descriptorFingerprint: string; response: "verified_bytes" | "injected_fingerprint_fault" }> = [];
  const searches: Array<{ method: string; query: string; count: number }> = [];
  const extractions: Array<{ snapshotId: string; fileId: string; path: string; byteDigest: string;
    returned: boolean; factIds: string[] }> = [];
  let rangeAttempts = 0, supportCalls = 0, postCloseDenied = false;
  function cancelled(): boolean {
    if (clock.monotonicMs() >= deadline) { deadlineExpired = true; abort.abort(); }
    return closed || abort.signal.aborted;
  }
  function current(): void {
    assert.ok(!cancelled(), "request_closed_or_expired");
    assertContextEngineShadowInputEquivalent(canonical);
  }
  function failure(q: ReadFileRequest, reason: RepositoryReadFailure["reason"]): RepositoryReadFailure {
    return { status: "failure", snapshotId: q.snapshotId, fileId: q.fileId, path: q.path,
      reason, message: "Controlled fixture read rejected.", retryable: false };
  }
  function eligible(q: ReadFileRequest) {
    current();
    const row = rowFor(q.path);
    if (!row || q.snapshotId !== canonical.snapshot.id || q.fileId !== row.descriptor.id ||
      q.path !== row.descriptor.path || q.expectedFingerprint !== row.descriptor.contentFingerprint) return undefined;
    return row;
  }
  const reader: RepositoryReaderPort = Object.freeze({
    async readFile(q: ReadFileRequest) {
      const row = eligible(q);
      if (!row) return failure(q, "fingerprint_mismatch");
      const d = row.descriptor;
      if (!d.readable || d.generated || d.secretRisk !== "none" || isSecretLikePath(q.path) ||
        pathMatchesNegativeConstraints(q.path, canonical.negativeConstraints) ||
        canonical.negativeConstraints.some((n) => n.kind === "semantic")) return failure(q, "restricted");
      if (!Number.isSafeInteger(q.maxBytes) || q.maxBytes < row.bytes.length ||
        q.maxBytes > canonical.executionBasis.policy.budget.maxFileBytes) return failure(q, "byte_limit");
      assert.equal(digest(row.bytes), row.byteDigest); // Source-byte seal, NOT the descriptor metadata hash.
      const content = row.bytes.toString("utf8");
      assert.equal(Buffer.byteLength(content, "utf8"), row.bytes.length);
      current();
      const fault = mode === "wrong_response_fingerprint";
      reads.push({ snapshotId: q.snapshotId, fileId: q.fileId, path: q.path, byteDigest: row.byteDigest,
        bytes: row.bytes.length, descriptorFingerprint: d.contentFingerprint,
        response: fault ? "injected_fingerprint_fault" : "verified_bytes" });
      assert.ok(reads.length <= canonical.executionBasis.policy.budget.maxFileReads);
      // The negative scenario alters ONLY the response fingerprint. It creates no
      // successful operation record: the genuine Runner must reject this response.
      return { status: "success" as const, snapshotId: q.snapshotId, fileId: q.fileId, path: q.path, content,
        contentFingerprint: fault ? d.contentFingerprint + "-fault" : d.contentFingerprint,
        bytesRead: row.bytes.length, startLine: 1, endLine: content.split(/\r\n|\n|\r/u).length };
    },
    async readRange(q: ReadRangeRequest) {
      eligible(q); rangeAttempts += 1;
      return failure(q, "range_invalid"); // This profile admits only full-file bridge reads.
    },
  });
  const baseSearch = createLiveRepositorySearch({ inventory: canonical.inventory, snapshot: canonical.snapshot,
    negativeConstraints: canonical.negativeConstraints, cancellation: { isCancellationRequested: cancelled }, abortSignal: abort.signal });
  async function search(method: keyof RepositorySearchPort, q: TextSearchQuery) {
    current();
    const results = await baseSearch[method](q); // Exactly one delegate; preserve original array/results.
    current(); searches.push({ method, query: q.query, count: results.length });
    assert.ok(searches.length <= canonical.executionBasis.policy.budget.maxOperations);
    return results;
  }
  const searchPort: RepositorySearchPort = Object.freeze({
    searchPaths: (q: TextSearchQuery) => search("searchPaths", q), searchText: (q: TextSearchQuery) => search("searchText", q),
    searchSymbols: (q: TextSearchQuery) => search("searchSymbols", q),
  });
  function checkExtractorInput(input: ExtractorInput) {
    current(); const row = rowFor(input.path);
    assert.ok(row && input.snapshotId === canonical.snapshot.id && input.fileId === row.descriptor.id &&
      input.contentFingerprint === row.descriptor.contentFingerprint && input.content === row.bytes.toString("utf8"));
    assert.equal(digest(Buffer.from(input.content, "utf8")), row.byteDigest);
    return row;
  }
  const timer = setTimeout(() => { deadlineExpired = true; abort.abort(); }, Math.max(1, deadline - clock.monotonicMs()));
  try {
    current(); stage = "genuine_parser_admission";
    const { createTypeScriptJavaScriptFactExtractor } = await import("../adapters/extraction/typescriptJavaScriptFactExtractor.js");
    current(); genuine = createTypeScriptJavaScriptFactExtractor(clock);
    assert.equal(genuine.id, EXTRACTOR_ID); assert.equal(genuine.version, "1");
    extractorIdentity = { id: genuine.id, version: genuine.version };
    const extractor: FactExtractorPort = Object.freeze({ id: genuine.id, version: genuine.version,
      supports(input: ExtractorInput) { checkExtractorInput(input); supportCalls += 1; return genuine!.supports(input); },
      async extract(input: ExtractorInput) {
        const row = checkExtractorInput(input);
        const event = { snapshotId: input.snapshotId as string, fileId: input.fileId as string, path: input.path,
          byteDigest: row.byteDigest, returned: false, factIds: [] as string[] };
        extractions.push(event);
        const extraction = await genuine!.extract(input); // Unmodified genuine parser result, never fabricated facts.
        current(); event.returned = true; event.factIds = extraction.facts.map((f) => f.id);
        return extraction;
      },
    });
    stage = "runner_construction";
    runner = createProductionInvestigationRunner({ clock, cancellation: { isCancellationRequested: cancelled },
      repositoryReader: reader, repositorySearch: searchPort, extractors: [extractor], plannerSignal: abort.signal });
    const input: InvestigationRunnerInput = { investigationId: ("integration-" + mode) as InvestigationRunnerInput["investigationId"],
      snapshot: canonical.snapshot, purpose: "implementation_context",
      request: { requestId: ("request-" + mode) as NonNullable<InvestigationRunnerInput["request"]>["requestId"],
        projectId: canonical.projectId, task: { normalizedTask: canonical.normalizedTask }, snapshot: canonical.snapshot,
        explicitTargets: canonical.explicitTargets, negativeConstraints: canonical.negativeConstraints,
        budget: canonical.executionBasis.policy.budget, purpose: "implementation_context" },
      questions: [], claims: [], hypotheses: [], entities: [], facts: [], evidence: [], findings: [],
      contradictions: [], knowledgeGaps: [], operationCandidates: [...proposals.operations],
      budget: canonical.executionBasis.policy.budget, plannerPolicy: canonical.executionBasis.plannerPolicy, deadlineMonotonicMs: deadline };
    current(); stage = "runner_execution"; engineInvoked = true;
    try { result = await runner.run(input); } finally { runnerPromiseSettled = true; }
    stage = "settled_result";
    assert.equal(result.snapshotId, canonical.snapshot.id); assert.equal(result.investigationId, input.investigationId);
    assert.equal(result.phase, "stopped"); assert.equal(result.safeToProject, result.stop.safeToProject);
    assert.deepEqual(result.budgetState.budget, canonical.executionBasis.policy.budget);
    current();
  } catch (error) {
    failureCode = error instanceof InvestigationRunnerError ? error.code : "integration_attempt_failed";
  } finally {
    // No Promise.race loser: normal cleanup follows settlement of the real run.
    clearTimeout(timer); closed = true; abort.abort(); runner = undefined; genuine = undefined;
    const d = rows[0]!.descriptor;
    await assert.rejects(reader.readFile({ snapshotId: canonical.snapshot.id, fileId: d.id, path: d.normalizedPath,
      expectedFingerprint: d.contentFingerprint, maxBytes: d.sizeBytes }));
    postCloseDenied = true;
  }
  const records = result?.operationRecords ?? [];
  const candidateReads = records.filter((r) => r.operation.type === "read_file" && proposedIds.has(r.operation.id));
  const completeReads = candidateReads.filter((r) => r.status === "completed");
  const parsed = records.filter((r) => r.operation.type === "parse_file" && r.status === "completed");
  const facts = result?.facts.filter((f) => f.provenance.extractorId === EXTRACTOR_ID) ?? [];
  const selected = result?.trace.filter((e) => e.type === "operation_selected") ?? [];
  const receipt = { mode, engineInvoked, runnerPromiseSettled, failureCode, stage, extractorIdentity,
    identity: { taskFingerprint: canonical.taskFingerprint, clarificationFingerprint: canonical.clarificationFingerprint,
      snapshotId: canonical.snapshot.id, snapshotRootFingerprint: canonical.snapshot.rootFingerprint,
      configurationFingerprint: canonical.configurationFingerprint, basisIdentity: proposals.basisIdentity,
      retrievalMetadataIdentity: proposals.retrievalMetadataIdentity },
    basisStatus: canonical.retrievalBasisPreparation?.status ?? "absent", explicitTargets: canonical.explicitTargets.length,
    discoveryAndBridge: { reason: proposals.discoveryReason, accounting: proposals.accounting, associations: proposals.associations,
      operationIds: proposals.operations.map((o) => o.id) },
    source: rows.map((r) => ({ fileId: r.descriptor.id, path: r.descriptor.normalizedPath, bytes: r.bytes.length,
      byteDigest: r.byteDigest, canonicalMetadataFingerprint: r.descriptor.contentFingerprint })),
    states: { candidate_proposed: proposals.operations.length > 0,
      read_selected: result ? selected.some((e) => e.operationType === "read_file" && proposedIds.has(e.operationId)) : null,
      read_executed: reads.length > 0, read_completed: result ? completeReads.length > 0 : null,
      parse_selected: result ? selected.some((e) => e.operationType === "parse_file") : null, parse_executed: extractions.length > 0,
      fact_extracted: result ? facts.length > 0 : null, ownership_proven: "NOT_ESTABLISHED_BY_THIS_TEST" },
    observations: result ? { selected, plannerSources: result.trace.filter((e) => e.type === "planner_proposal_synthesized"),
      records: records.map((r) => ({ id: r.operation.id, type: r.operation.type,
      status: r.status, ...( "path" in r.operation ? { path: r.operation.path } : {}), actualCost: r.actualCost ?? null,
      errorCode: r.error?.code ?? null, producedFactIds: r.producedFactIds })),
      coverage: result.coverage, stopReason: result.stop.reason, safeToProject: result.safeToProject,
      budgetUsage: result.budgetState.usage, completedReadCount: completeReads.length, parsedFileCount: result.coverage.filesParsed,
      sourceFacts: facts.map((f) => ({ id: f.id, predicate: f.predicate, snapshotId: f.snapshotId,
        source: f.source, provenance: f.provenance })), entityCount: result.entities.length, evidenceCount: result.evidence.length,
      findings: result.findings.map((f) => ({ id: f.id, type: f.type, status: f.status, authorizationHint: f.authorizationHint })),
      relationshipOperations: records.filter((r) => r.operation.type === "follow_relationship").length,
      stopChecks: result.trace.filter((e) => e.type === "stop_checked") } : null,
    portObservations: { reads, rangeAttempts, searches, supportCalls, extractions, postCloseDenied },
    policy: canonical.executionBasis.policy, plannerPolicy: canonical.executionBasis.plannerPolicy,
    timing: { elapsedMs: clock.monotonicMs() - started, deadlineMonotonicMs: deadline, deadlineExpired,
      closedAfterSettledAttempt: !engineInvoked || runnerPromiseSettled },
    primaryInvoked: false, executionAuthority: "none", fullProductionParity: false, semanticVerdict: null,
    limitations: ["fixed_sparse_fixture_metadata_not_scanner_output", "canonical_metadata_fingerprint_is_not_byte_sha256",
      "read_call_to_operation_correlated_by_exact_tuple_not_port_operation_id", "no_additional_owner_projection_or_edit_authorization",
      "trusted_dependency_bootstrap_not_os_sandbox", "parser_gc_or_revocation_not_claimed"] };
  assert.ok(Buffer.byteLength(JSON.stringify(receipt), "utf8") <= 96 * 1024, "receipt_bounds");
  // Raw result remains internal for assertions only; no runner/port/parser escapes.
  return { receipt, result, completeReads, candidateReads, parsed, facts, rows: rows.map((r) => ({ fileId: r.descriptor.id, bytes: r.bytes.length })) };
}

async function main(): Promise<void> {
  const attempts: Array<Awaited<ReturnType<typeof attempt>>["receipt"]> = [];
  const outcomes: Array<{ name: string; status: "PASS" | "FAIL" | "NOT_RUN" }> = [];
  const cases: Array<[string, () => void | Promise<void>]> = [
    ["01 owned canonical admission, stale/foreign denial and conservative safety", admissionCases],
    ["02 bridge read executes and genuine parser facts commit through production Runner", async () => {
      const a = await attempt("positive"); attempts.push(a.receipt);
      assert.equal(a.receipt.failureCode, null); assert.ok(a.result);
      assert.equal(a.receipt.basisStatus, "prepared");
      assert.ok(a.receipt.engineInvoked && a.receipt.runnerPromiseSettled && !a.receipt.timing.deadlineExpired);
      assert.ok(a.receipt.states.candidate_proposed && a.receipt.states.read_selected && a.receipt.states.read_executed && a.receipt.states.read_completed);
      assert.ok(a.receipt.states.parse_selected && a.receipt.states.parse_executed && a.receipt.states.fact_extracted);
      assert.ok(a.result.trace.some((e) => e.type === "planner_proposal_synthesized" && e.source === "caller_seed" &&
        e.operationType === "read_file" && a.receipt.discoveryAndBridge.operationIds.includes(e.operationId)));
      assert.ok(a.receipt.portObservations.searches.length > 0 && a.receipt.portObservations.searches.every((s) => s.count === 0));
      assert.ok(a.completeReads.every((r) => r.operation.questionIds.length === 0 && r.operation.hypothesisIds.length === 0));
      assert.ok(a.completeReads.every((r) => a.receipt.portObservations.reads.some((e) =>
        e.response === "verified_bytes" && "path" in r.operation && e.path === r.operation.path && e.snapshotId === a.result!.snapshotId &&
        r.actualCost?.fileBytes === e.bytes)));
      assert.ok(a.parsed.length > 0 && a.facts.length > 0);
      for (const fact of a.facts) {
        assert.equal(fact.source.kind, "source_span");
        assert.ok(fact.source.kind === "source_span");
        const source = fact.source;
        const row = a.receipt.source.find((r) => r.path === source.path);
        assert.ok(row && fact.snapshotId === a.result.snapshotId && source.snapshotId === a.result.snapshotId &&
          source.fileId === row.fileId && source.contentFingerprint === row.canonicalMetadataFingerprint && fact.provenance.method === "compiler_api");
        assert.equal(fact.provenance.extractorVersion, "1");
        assert.ok(a.parsed.some((p) => p.operation.id === fact.provenance.operationId && p.producedFactIds.includes(fact.id)));
        assert.ok(a.receipt.portObservations.extractions.some((e) => e.returned && e.fileId === row.fileId && e.factIds.includes(fact.id)));
      }
      assert.ok(a.parsed.every((p) => a.completeReads.some((r) => "path" in p.operation && "path" in r.operation && p.operation.path === r.operation.path)));
      assert.equal(a.receipt.portObservations.rangeAttempts, 0);
      assert.ok(a.receipt.portObservations.postCloseDenied);
      assert.ok(!a.result.operationRecords.some((r) => r.status === "failed" || r.status === "blocked"));
      for (const key of COST_KEYS) assert.ok(Number.isSafeInteger(a.result.budgetState.usage[key]) && a.result.budgetState.usage[key] >= 0);
      assert.equal(a.receipt.states.ownership_proven, "NOT_ESTABLISHED_BY_THIS_TEST");
    }],
    ["03 no-basis control retains genuine no-additional-read behavior", async () => {
      const a = await attempt("no_basis"); attempts.push(a.receipt);
      assert.equal(a.receipt.failureCode, null); assert.ok(a.result && a.receipt.runnerPromiseSettled);
      assert.equal(a.receipt.discoveryAndBridge.reason, "basis_absent");
      assert.deepEqual(a.receipt.discoveryAndBridge.operationIds, []);
      assert.equal(a.receipt.portObservations.reads.length, 0); assert.equal(a.receipt.portObservations.extractions.length, 0);
      assert.equal(a.result.coverage.filesRead, 0); assert.equal(a.result.coverage.filesParsed, 0); assert.equal(a.result.facts.length, 0);
      assert.equal(a.result.stop.reason, "no_grounded_lead");
    }],
    ["04 selected read with mismatched response never counts as completed extraction", async () => {
      const a = await attempt("wrong_response_fingerprint"); attempts.push(a.receipt);
      assert.equal(a.receipt.failureCode, null); assert.ok(a.result && a.receipt.runnerPromiseSettled);
      assert.ok(a.receipt.states.read_selected && a.receipt.states.read_executed);
      assert.ok(a.candidateReads.some((r) => r.status === "failed" && r.error?.code === "repository_changed"));
      assert.equal(a.completeReads.length, 0); assert.equal(a.facts.length, 0);
      assert.equal(a.receipt.portObservations.extractions.length, 0);
      assert.equal(a.result.coverage.filesRead, 0); assert.equal(a.result.coverage.filesParsed, 0);
      assert.equal(a.result.stop.reason, "repository_changed"); assert.equal(a.result.safeToProject, false);
    }],
  ];
  for (const [name] of cases) outcomes.push({ name, status: "NOT_RUN" });
  for (let i = 0; i < cases.length; i += 1) {
    try { await cases[i]![1](); outcomes[i]!.status = "PASS"; process.stdout.write("PASS " + cases[i]![0] + "\n"); }
    catch { outcomes[i]!.status = "FAIL"; process.stderr.write("FAIL " + cases[i]![0] + "\n"); process.exitCode = 1; break; }
  }
  const receipt = { profile: "inert_candidate_to_runner_mechanical_integration", outcomes, attempts,
    declaredMaximumRunnerAttempts: 3, fullPrimaryParity: false, semanticVerdict: null };
  const serialized = JSON.stringify(receipt);
  assert.ok(Buffer.byteLength(serialized, "utf8") <= 256 * 1024, "aggregate_receipt_bounds");
  process.stdout.write("RETRIEVAL_BRIDGE_RUNNER_INTEGRATION_RECEIPT " + serialized + "\n");
  if (outcomes.every((o) => o.status === "PASS")) process.stdout.write("retrieval_bridge_runner_integration_complete 4/4\n");
}

// Exact guard is only an opt-in, NOT owner authorization or an execution permit.
// Future runtime approval must also provide a separately bounded child process.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--separately-authorized-retrieval-bridge-runner-integration-test") {
    process.stderr.write("separate_owner_authorization_required\n"); process.exitCode = 1;
  } else {
    main().catch(() => { process.stderr.write("retrieval_bridge_runner_integration_failed\n"); process.exitCode = 1; });
  }
}
