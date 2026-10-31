import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { createProductionInvestigationRunner } from "../assembly/productionInvestigationRunner.js";
import { createLiveRepositorySearch } from "../adapters/liveShadow/liveRepositorySearch.js";
import { prepareContextEngineShadowInput, assertContextEngineShadowInputEquivalent } from "../shadow/shadowInputPreparation.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { prepareRetrievalCandidateOperations } from "../application/retrievalCandidateOperationBridge.js";
import { validateOperation } from "../application/operationIdentity.js";
import { buildPureDeterministicTaskIntentFallback } from "../../ollama/taskIntentFallbackPure.js";
import { parseTaskBehaviorObjective } from "../application/taskBehaviorObjective.js";
import { compareTaskSourceWitnesses } from "../application/sourceBehaviorWitness.js";
import { NUMERIC_GUARD_PROFILE, NUMERIC_GUARD_EXTRACTOR_ID, inspectNumericGuardExtraction } from "../adapters/extraction/numericGuardFactExtractorCore.js";
import { TYPESCRIPT_PARSER_FUNCTIONS, NUMERIC_GUARD_PARSER_FUNCTIONS } from "../adapters/extraction/typescriptParserCapabilities.js";
import { createOptInNumericGuardExtractor } from "../adapters/extraction/optInNumericGuardExtractor.js";
import type { ExtractionResult, ExtractorInput, FactExtractorPort } from "../ports/factExtractorPort.js";
import type { ClockPort } from "../ports/clockPort.js";
import type { ReadFileRequest, RepositoryReaderPort } from "../ports/repositoryReaderPort.js";
import type { RepositorySearchPort, SearchResult } from "../ports/repositorySearchPort.js";
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";
import type { FactRecord, InvestigationOperationRecord } from "../contracts/index.js";
import type { InvestigationRunnerInput, InvestigationRunnerResult } from "../application/investigationRunnerTypes.js";
import type { GenuineTypeScriptParserCustodian, GenuineParserGrant } from "../adapters/extraction/genuineTypeScriptParserAdmission.js";

// All scenarios NOT_RUN. Importing this module constructs no port, source,
// parser, fixture or Runner. Future approval must cover ONE genuine Runner run
// plus the bounded direct parser-contract cases. No inspected source is executed.
const digest = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");

async function runnerQualification() {
  const clock: ClockPort = Object.freeze({ nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) });
  const start = clock.monotonicMs(), policy = DEFAULT_TASK_PACK_PRIMARY_POLICY, deadline = start + policy.timeoutMs;
  const abort = new AbortController();
  let closed = false, expired = false, invoked = false, settled = false, postCloseDenied = false;
  const cleanup = { closed: false, postCloseDenied: false, parserRevoked: false, runnerSettled: false };
  const timing = { elapsedMs: 0, requestDeadlineMs: policy.timeoutMs, expired: false };
  const cancelled = () => {
    if (clock.monotonicMs() >= deadline) { expired = true; abort.abort(); }
    return closed || abort.signal.aborted;
  };
  const current = () => assert.ok(!cancelled(), "request_closed_or_expired");
  const task = "Find a local function that returns true when its finite-number argument is less than 10 and false otherwise.";
  const parsed = parseTaskBehaviorObjective(task);
  assert.ok(parsed.status === "accepted");
  // Fixed unrelated source DATA. Names/paths are absent from the request.
  const fixturePath = "lib/alpha.ts";
  const text = "export function sample(value: number): boolean { if (value < 10) return true; return false; }\n";
  const bytes = Buffer.from(text, "utf8"), byteSeal = digest(bytes);
  assert.equal(bytes.length, 94);
  assert.equal(byteSeal, "e09043797bf85e47072a19a1df153e907e9a7fe1e1d7be3aa59c15ffc7d767ce");
  const file: ProjectInventoryFile = { path: fixturePath, name: "alpha.ts", extension: ".ts", kind: "source", role: "utility",
    imports: [], exports: ["sample"], symbols: ["sample"],
    // Truthful, sparse fixture metadata: this keyword occurs in the fixed text.
    // It is a navigation hint, NOT a behavior observation or scanner attestation.
    textHints: ["function"], contentPreview: text, sizeBytes: bytes.length, depth: 1, canReadText: true, isLikelyGenerated: false };
  assert.ok(/\bfunction\b/u.test(text));
  const inventory: ProjectInventory = { rootPath: path.resolve("/__inert_numeric_guard_fixture__"), totalFiles: 1,
    scannedFiles: 1, truncated: false, notes: [], files: [file] };
  const intent = buildPureDeterministicTaskIntentFallback({ rawTask: task, taskType: "review", projectTree: [fixturePath] });
  const canonical = prepareContextEngineShadowInput({ projectId: "numeric-guard-qualification", projectRoot: inventory.rootPath,
    inventory, normalizedTask: task, clarificationBasis: [], structuredTargets: [], protectedScopes: [],
    executionBasis: createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: intent.taskArea,
      plannerMode: "deterministic" }), createdAt: clock.nowIso(), retrievalIntent: intent });
  assertContextEngineShadowInputEquivalent(canonical);
  const proposals = prepareRetrievalCandidateOperations(canonical);
  assert.deepEqual(canonical.explicitTargets, []);
  assert.ok(proposals.operations.length > 0, "genuine_discovery_must_reach_fixture_without_injected_read");
  assert.ok(proposals.operations.every((o) => o.type === "read_file" && !o.questionIds.length && !o.hypothesisIds.length));
  const descriptor = canonical.snapshot.files[0]!;
  assert.equal(descriptor.normalizedPath, fixturePath); assert.equal(descriptor.sizeBytes, bytes.length);
  assert.ok(descriptor.readable && !descriptor.generated && descriptor.secretRisk === "none");
  const reads: Array<{ fileId: string; path: string; bytes: number; byteSha256: string; descriptorFingerprint: string }> = [];
  const extractions: Array<{ input: ExtractorInput; result: ExtractionResult }> = [];
  function admitRead(q: ReadFileRequest): void {
    current(); assertContextEngineShadowInputEquivalent(canonical);
    assert.equal(q.snapshotId, canonical.snapshot.id); assert.equal(q.fileId, descriptor.id);
    assert.equal(q.path, descriptor.normalizedPath); assert.equal(q.expectedFingerprint, descriptor.contentFingerprint);
    assert.ok(Number.isSafeInteger(q.maxBytes) && q.maxBytes >= bytes.length && q.maxBytes <= policy.budget.maxFileBytes);
    assert.equal(digest(bytes), byteSeal); assert.equal(bytes.toString("utf8"), text);
  }
  const reader: RepositoryReaderPort = Object.freeze({
    async readFile(q: ReadFileRequest) {
      admitRead(q);
      reads.push({ fileId: q.fileId, path: q.path, bytes: bytes.length, byteSha256: byteSeal, descriptorFingerprint: descriptor.contentFingerprint });
      assert.ok(reads.length <= policy.budget.maxFileReads);
      return { status: "success" as const, snapshotId: q.snapshotId, fileId: q.fileId, path: q.path, content: bytes.toString("utf8"),
        contentFingerprint: descriptor.contentFingerprint, bytesRead: bytes.length, startLine: 1, endLine: text.split("\n").length };
    },
    async readRange() { throw new Error("range_not_authorized_by_fixture"); },
  });
  const searchDelegate = createLiveRepositorySearch({ inventory: canonical.inventory, snapshot: canonical.snapshot,
    negativeConstraints: canonical.negativeConstraints, cancellation: { isCancellationRequested: cancelled }, abortSignal: abort.signal });
  // D6 observes only actual calls; no query text/source body is retained here.
  const observationLimits = { calls: Math.min(20, policy.budget.maxOperations),
    leads: Math.min(32, policy.budget.maxOperations * canonical.executionBasis.plannerPolicy.searchResultLimit),
    summaries: Math.min(32, policy.budget.maxOperations * 2), ids: 32 };
  const observationFlags = { calls: false, leads: false, summaries: false, data: false, capture: false, afterClose: false };
  let searchCallCount = 0, storedLeadCount = 0;
  const searchTypes = { searchPaths: "search_paths", searchText: "search_text", searchSymbols: "search_symbols" } as const;
  function observedId(value: unknown): string {
    if (typeof value === "string" && value.length <= 160 && /^[A-Za-z0-9_.:-]+$/u.test(value)) return value;
    observationFlags.data = true; return "UNRECORDED";
  }
  function observedPath(value: string): string {
    if (value.length <= 240 && /^[A-Za-z0-9_./-]+$/u.test(value) && !value.startsWith("/") &&
      !value.split("/").some((part) => !part || part === "." || part === "..")) return value;
    observationFlags.data = true; return "UNRECORDED";
  }
  function observedNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    observationFlags.data = true; return null;
  }
  function queryCorrelation(value: string): string {
    if (value.length <= 4096) return digest(value); // actual case-sensitive query, never a presumed target
    observationFlags.data = true; return "UNRECORDED";
  }
  function captureLead(lead: SearchResult) {
    const file = canonical.snapshot.files.find((item) => item.normalizedPath === lead.path);
    return { snapshotId: observedId(lead.snapshotId), entityId: lead.entityId === undefined ? null : observedId(lead.entityId),
      path: observedPath(lead.path), canonicalFileId: file ? observedId(file.id) : null,
      canonicalFingerprint: file ? observedId(file.contentFingerprint) : null,
      snapshotMatches: lead.snapshotId === canonical.snapshot.id,
      entityMatches: file !== undefined && (lead.entityId === undefined || lead.entityId === file.id),
      source: lead.source === undefined ? null : {
        snapshotId: observedId(lead.source.snapshotId), fileId: observedId(lead.source.fileId), path: observedPath(lead.source.path),
        contentFingerprint: observedId(lead.source.contentFingerprint),
        startLine: observedNumber(lead.source.startLine), startColumn: observedNumber(lead.source.startColumn),
        endLine: observedNumber(lead.source.endLine), endColumn: observedNumber(lead.source.endColumn) } };
  }
  type SearchObservation = { sequence: number; method: keyof RepositorySearchPort; operationType: string;
    snapshotId: string; querySha256: string; limit: number | null; status: "pending" | "completed" | "rejected";
    returnedLeadCount: number | null; leads: Array<ReturnType<typeof captureLead>> };
  const searchObservations: SearchObservation[] = [];
  function observeSearch(method: keyof RepositorySearchPort,
    query: Parameters<RepositorySearchPort["searchText"]>[0], invoke: () => Promise<SearchResult[]>): Promise<SearchResult[]> {
    let observation: SearchObservation | undefined;
    try {
      searchCallCount += 1;
      if (closed) observationFlags.afterClose = true;
      if (searchObservations.length < observationLimits.calls) {
        observation = { sequence: searchCallCount, method, operationType: searchTypes[method],
          snapshotId: observedId(query.snapshotId), querySha256: queryCorrelation(query.query), limit: observedNumber(query.limit),
          status: "pending", returnedLeadCount: null, leads: [] };
        searchObservations.push(observation);
      }
      if (searchObservations.length >= observationLimits.calls) observationFlags.calls = true;
    } catch { observationFlags.capture = true; }
    let pending: Promise<SearchResult[]>;
    try { pending = invoke(); } catch (reason: unknown) {
      if (observation) observation.status = "rejected";
      throw reason; // preserve the genuine synchronous rejection object
    }
    try {
      // Observe settlement before the Runner's await continuation, but return the
      // SAME original promise. Neither observer callback throws or awaits work.
      void pending.then((results) => {
        try {
          if (closed) observationFlags.afterClose = true;
          if (!observation) return;
          observation.status = "completed"; observation.returnedLeadCount = results.length;
          const count = Math.min(results.length, observationLimits.leads - storedLeadCount);
          for (let index = 0; index < count; index += 1) {
            observation.leads.push(captureLead(results[index]!)); storedLeadCount += 1;
          }
          if (count < results.length || storedLeadCount >= observationLimits.leads) observationFlags.leads = true;
        } catch { observationFlags.capture = true; }
      }, () => {
        if (closed) observationFlags.afterClose = true;
        if (observation) observation.status = "rejected";
      });
    } catch { observationFlags.capture = true; }
    return pending;
  }
  const search: RepositorySearchPort = {
    searchPaths(query) { return observeSearch("searchPaths", query, () => searchDelegate.searchPaths(query)); },
    searchText(query) { return observeSearch("searchText", query, () => searchDelegate.searchText(query)); },
    searchSymbols(query) { return observeSearch("searchSymbols", query, () => searchDelegate.searchSymbols(query)); },
  };
  const timer = setTimeout(() => { expired = true; abort.abort(); }, Math.max(1, deadline - clock.monotonicMs()));
  let custodian: GenuineTypeScriptParserCustodian | undefined;
  let grant: GenuineParserGrant | undefined;
  try {
    current();
    const admission = await import("../adapters/extraction/genuineTypeScriptParserAdmission.js");
    current(); custodian = admission.createGenuineTypeScriptParserCustodian(); grant = custodian.admit();
    const genuine = createOptInNumericGuardExtractor(custodian, grant.session, grant.custody, clock);
    const extractor: FactExtractorPort = Object.freeze({ id: genuine.id, version: genuine.version,
      supports(input: ExtractorInput) { current(); return genuine.supports(input); },
      async extract(input: ExtractorInput) {
        current(); assert.equal(input.content, text); assert.equal(digest(input.content), byteSeal);
        assert.equal(input.snapshotId, canonical.snapshot.id); assert.equal(input.fileId, descriptor.id);
        assert.equal(input.path, descriptor.normalizedPath); assert.equal(input.contentFingerprint, descriptor.contentFingerprint);
        const result = await genuine.extract(input); // Exactly one real parser pass here.
        current(); extractions.push({ input: { ...input }, result }); return result;
      },
    });
    const runner = createProductionInvestigationRunner({ clock, cancellation: { isCancellationRequested: cancelled },
      repositoryReader: reader, repositorySearch: search, extractors: [extractor], plannerSignal: abort.signal });
    // NO default extractor in registry, no fake planner, no success/fact seed.
    const input: InvestigationRunnerInput = { investigationId: "investigation_numeric_guard" as InvestigationRunnerInput["investigationId"],
      snapshot: canonical.snapshot, purpose: "implementation_context",
      request: { requestId: "request_numeric_guard" as NonNullable<InvestigationRunnerInput["request"]>["requestId"],
        projectId: canonical.projectId, task: { normalizedTask: task }, snapshot: canonical.snapshot,
        explicitTargets: canonical.explicitTargets, negativeConstraints: canonical.negativeConstraints, budget: policy.budget,
        purpose: "implementation_context" }, questions: [], claims: [], hypotheses: [], entities: [], facts: [], evidence: [], findings: [],
      contradictions: [], knowledgeGaps: [], operationCandidates: [...proposals.operations], budget: policy.budget,
      plannerPolicy: canonical.executionBasis.plannerPolicy, deadlineMonotonicMs: deadline };
    assert.equal(input.plannerPolicy.maxOperationsPerRound, 1);
    assert.deepEqual(policy.budget, { maxOperations: 20, maxFileReads: 8, maxFileBytes: 512000, maxParsedFiles: 7,
      maxRelationshipHops: 12, maxWallTimeMs: 1500, maxPlannerRounds: 10, maxConcurrentOperations: 1 });
    assert.equal(policy.timeoutMs, 1750);
    current(); invoked = true;
    let result: InvestigationRunnerResult;
    try { result = await runner.run(input); } finally { settled = true; }
    current();
    assert.equal(result.phase, "stopped"); assert.equal(result.snapshotId, canonical.snapshot.id);
    assert.deepEqual(result.budgetState.budget, policy.budget);
    // D9 checks procedural purpose only. These closure-owned factories above,
    // the pinned native producer inventory and the sole run provide custody;
    // no structural DTO, deterministic ID or local check grants native authority.
    type Purpose = { questionIds: readonly string[]; hypothesisIds: readonly string[] };
    type Category = "byte_accounting" | "native_issuance" | "call_correlation" | "lead_admission" |
      "source_identity" | "atomic_commit" | "chronology" | "exact_union" | "duplicate_operation" |
      "parse_predecessor" | "observation_incomplete";
    type Rejected = { ok: false; category: Category; reason: string;
      expectedQuestionCount?: number; expectedHypothesisCount?: number };
    type LocalPurposeCheck = Rejected | { ok: true; expectedQuestionIds: string[]; expectedHypothesisIds: string[] };
    type Window = { proposal: number; selected: number; committed: number; completed: number; round: number };
    type Op = InvestigationOperationRecord["operation"];
    type SearchEdge = { operationType: string; querySha256: string; purpose: Purpose;
      status: InvestigationOperationRecord["status"]; committed: boolean; window: Window; call: SearchObservation };
    type ReadView = { issued: Purpose; initial: readonly Purpose[]; actual: Purpose;
      source: { snapshotId: string; fileId: string; path: string; fingerprint: string };
      selected: number; searches: readonly SearchEdge[]; callCount: number; leadCount: number;
      searchLimit: number; complete: boolean };
    type OwnedReadCheck = Rejected | { ok: true; expectedQuestionIds: string[]; expectedHypothesisIds: string[]; view: ReadView };
    const reject = (category: Category, reason: string): Rejected => ({ ok: false, category, reason });
    const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
      a.length === b.length && a.every((value, index) => value === b[index]);
    function orderedIds(values: readonly string[], prefix: string): boolean {
      if (!Array.isArray(values) || values.length > observationLimits.ids) return false;
      for (let index = 0; index < values.length; index += 1) {
        const value = values[index];
        if (typeof value !== "string" || !value.startsWith(prefix) || value.length > 160 ||
          !/^[A-Za-z0-9_.:-]+$/u.test(value) || (index > 0 && values[index - 1]! >= value)) return false;
      }
      return true;
    }
    const validPurpose = (purpose: Purpose, issued: Purpose): boolean =>
      orderedIds(purpose.questionIds, "question-") && orderedIds(purpose.hypothesisIds, "hypothesis-") &&
      purpose.questionIds.every((id) => issued.questionIds.includes(id)) &&
      purpose.hypothesisIds.every((id) => issued.hypothesisIds.includes(id));
    const samePurpose = (a: Purpose, b: Purpose): boolean =>
      sameIds(a.questionIds, b.questionIds) && sameIds(a.hypothesisIds, b.hypothesisIds);
    function isSearch(operation: Op): operation is Extract<Op, { type: "search_paths" | "search_text" | "search_symbols" }> {
      return operation.type === "search_paths" || operation.type === "search_text" || operation.type === "search_symbols";
    }
    // Pure constraints over primitive projections. Inert copies exercise only
    // this kernel; they never satisfy the separate owned-result checks below.
    function readConstraints(view: ReadView): LocalPurposeCheck {
      if (!view.complete || view.callCount !== view.searches.length || view.callCount > observationLimits.calls ||
        view.leadCount > observationLimits.leads || view.initial.length !== 1 ||
        !Number.isSafeInteger(view.searchLimit) || view.searchLimit < 1 ||
        !Number.isSafeInteger(view.selected) || view.selected < 0) {
        return reject("observation_incomplete", "incomplete_collection");
      }
      if (!orderedIds(view.issued.questionIds, "question-") || !orderedIds(view.issued.hypothesisIds, "hypothesis-") ||
        !validPurpose(view.actual, view.issued) || view.initial.some((p) =>
          !validPurpose(p, view.issued) || p.questionIds.length !== 0 || p.hypothesisIds.length !== 0)) {
        return reject("native_issuance", "unissued_or_malformed_purpose");
      }
      const q = new Set<string>(view.initial.flatMap((p) => [...p.questionIds]));
      const h = new Set<string>(view.initial.flatMap((p) => [...p.hypothesisIds]));
      const correlations = new Set<string>();
      let leadCount = 0, previousCompletion = -1;
      for (const [index, edge] of view.searches.entries()) {
        const call = edge.call, w = edge.window;
        if (edge.status !== "completed" || call.status !== "completed") return reject("call_correlation", "unfinished_search");
        if (!edge.committed) return reject("atomic_commit", "search_not_committed");
        if (!validPurpose(edge.purpose, view.issued)) return reject("native_issuance", "unissued_search_purpose");
        const key = edge.operationType + "\0" + call.snapshotId + "\0" + edge.querySha256;
        if (correlations.has(key)) return reject("call_correlation", "ambiguous_search_mapping");
        correlations.add(key);
        if (call.sequence !== index + 1 || searchTypes[call.method] !== edge.operationType ||
          call.operationType !== edge.operationType || call.querySha256 !== edge.querySha256 ||
          !/^[0-9a-f]{64}$/u.test(edge.querySha256) || call.snapshotId !== view.source.snapshotId ||
          call.limit !== view.searchLimit) return reject("call_correlation", "search_mapping_mismatch");
        if (![w.proposal, w.selected, w.committed, w.completed].every((n) => Number.isSafeInteger(n) && n >= 0) ||
          !(previousCompletion < w.proposal && w.proposal < w.selected && w.selected < w.committed &&
            w.committed < w.completed)) return reject("chronology", "search_trace_order");
        previousCompletion = w.completed;
        if (call.returnedLeadCount !== call.leads.length || call.leads.length > 1 ||
          call.leads.length > view.searchLimit) return reject("observation_incomplete", "lead_collection_mismatch");
        leadCount += call.leads.length;
        for (const lead of call.leads) {
          // Exact spanless one-file adapter profile. Lookup fingerprint is NOT
          // a returned SourceSpan fingerprint; real read custody is independent.
          if (lead.source !== null || lead.snapshotId !== view.source.snapshotId || lead.path !== view.source.path ||
            (lead.entityId !== null && lead.entityId !== view.source.fileId) ||
            lead.canonicalFileId !== view.source.fileId || lead.canonicalFingerprint !== view.source.fingerprint ||
            !lead.snapshotMatches || !lead.entityMatches) return reject("lead_admission", "fixed_profile_lead_mismatch");
          if (w.completed < view.selected) {
            edge.purpose.questionIds.forEach((id) => q.add(id));
            edge.purpose.hypothesisIds.forEach((id) => h.add(id));
          }
        }
      }
      if (leadCount !== view.leadCount) return reject("observation_incomplete", "stored_lead_count");
      const expectedQuestionIds = [...q].sort(), expectedHypothesisIds = [...h].sort();
      if (!sameIds(view.actual.questionIds, expectedQuestionIds) || !sameIds(view.actual.hypothesisIds, expectedHypothesisIds)) {
        return { ...reject("exact_union", "unexplained_or_missing_read_purpose"),
          expectedQuestionCount: expectedQuestionIds.length, expectedHypothesisCount: expectedHypothesisIds.length };
      }
      return { ok: true, expectedQuestionIds, expectedHypothesisIds };
    }
    function parseConstraints(actual: Purpose, predecessor: Purpose, issued: Purpose,
      readCompleted: number, parseSelected: number): LocalPurposeCheck {
      if (!Number.isSafeInteger(readCompleted) || !Number.isSafeInteger(parseSelected) ||
        readCompleted >= parseSelected) return reject("parse_predecessor", "read_not_before_parse");
      if (!validPurpose(actual, issued) || !samePurpose(actual, predecessor)) return reject("parse_predecessor", "purpose_not_inherited");
      return { ok: true, expectedQuestionIds: [...predecessor.questionIds], expectedHypothesisIds: [...predecessor.hypothesisIds] };
    }
    const windows = new Map<string, Window>();
    let readView: ReadView | undefined, correlatedSearchCount = 0, ownedTraceComplete = false;
    function checkOwnedRead(): OwnedReadCheck {
      const request = input.request;
      if (!request || result.investigationId !== input.investigationId || result.snapshotId !== input.snapshot.id ||
        request.snapshot !== canonical.snapshot || input.snapshot !== canonical.snapshot ||
        request.projectId !== canonical.projectId || request.task.normalizedTask !== task ||
        typeof request.requestId !== "string" || !/^[A-Za-z0-9_.:-]{1,160}$/u.test(request.requestId) ||
        request.purpose !== "implementation_context" || input.purpose !== request.purpose ||
        request.explicitTargets.length || request.negativeConstraints.length || request.priorKnowledge?.length ||
        canonical.explicitTargets.length || canonical.negativeConstraints.length ||
        [input.questions, input.hypotheses, input.claims, input.entities, input.facts, input.evidence,
          input.findings, input.contradictions, input.knowledgeGaps].some((rows) => rows.length !== 0)) {
        return reject("native_issuance", "current_request_or_closed_input");
      }
      try { assertContextEngineShadowInputEquivalent(canonical); } catch { return reject("source_identity", "invalid_canonical"); }
      const bridge = proposals.operations[0], association = proposals.associations[0];
      if (canonical.snapshot.files.length !== 1 || canonical.inventory.files.length !== 1 ||
        canonical.inventory.files[0]?.path !== descriptor.normalizedPath || descriptor.kind !== "source" ||
        descriptor.snapshotId !== canonical.snapshot.id || descriptor.path !== descriptor.normalizedPath ||
        !descriptor.readable || descriptor.generated || descriptor.secretRisk !== "none" ||
        canonical.snapshot.truncation.truncated || proposals.operations.length !== 1 || proposals.associations.length !== 1 ||
        !bridge || !association || !Object.isFrozen(proposals) || !Object.isFrozen(bridge) ||
        bridge.type !== "read_file" || bridge.path !== descriptor.normalizedPath ||
        bridge.questionIds.length || bridge.hypothesisIds.length ||
        proposals.snapshotId !== canonical.snapshot.id || proposals.snapshotRootFingerprint !== canonical.snapshot.rootFingerprint ||
        proposals.basisIdentity !== (canonical.retrievalBasis?.basisIdentity ?? null) ||
        proposals.retrievalMetadataIdentity !== (canonical.retrievalBasis?.identity.retrievalMetadataIdentity ?? null) ||
        association.operationId !== bridge.id || association.fileId !== descriptor.id ||
        association.normalizedPath !== descriptor.normalizedPath || association.descriptorFingerprint !== descriptor.contentFingerprint ||
        input.operationCandidates.length !== proposals.operations.length ||
        input.operationCandidates.some((operation, index) => operation !== proposals.operations[index])) {
        return reject("source_identity", "fixture_or_bridge_association");
      }
      // Factory selection is source-bound above, not a purported runtime brand:
      // no actionPlanner/custom planner, no prior graph, no caller parse/absence.
      if (!Object.isFrozen(result) || !Object.isFrozen(result.operationRecords) ||
        input.plannerPolicy.maxOperationsPerRound !== 1 || policy.budget.maxConcurrentOperations !== 1 ||
        result.operationRecords.length > policy.budget.maxOperations ||
        result.trace.length > policy.budget.maxOperations * observationLimits.summaries ||
        [result.questions, result.hypotheses, result.claims, result.knowledgeGaps].some((rows) => rows.length > observationLimits.ids) ||
        Object.values(observationFlags).some(Boolean) || searchObservations.some((call) => call.status !== "completed")) {
        return reject("observation_incomplete", "owned_collection_limit_or_flags");
      }
      const issued: Purpose = { questionIds: result.questions.map((item) => item.id), hypothesisIds: result.hypotheses.map((item) => item.id) };
      const claims = new Map(result.claims.map((claim) => [claim.id, claim]));
      if (!issued.questionIds.length || !issued.hypothesisIds.length ||
        !orderedIds(issued.questionIds, "question-") || !orderedIds(issued.hypothesisIds, "hypothesis-") ||
        !orderedIds(result.claims.map((claim) => claim.id), "claim-") || claims.size !== result.hypotheses.length ||
        new Set(result.hypotheses.map((item) => item.claimId)).size !== claims.size ||
        result.claims.some((claim) => claim.snapshotId !== canonical.snapshot.id ||
          claim.derivation.ruleId !== "ce2-04.deterministic-seed" || claim.derivation.ruleVersion !== "1" ||
          claim.derivation.inputFactIds.length !== 0) || result.hypotheses.some((hypothesis) => !claims.has(hypothesis.claimId))) {
        return reject("native_issuance", "native_sets_or_claim_associations");
      }
      const records = new Map<string, InvestigationOperationRecord>();
      const keys = new Set<string>();
      for (const record of result.operationRecords) {
        const operation = record.operation;
        if (!Object.isFrozen(record) || !result.operationRecords.includes(record) ||
          records.has(operation.id) || keys.has(operation.deduplicationKey)) return reject("duplicate_operation", "record_not_unique");
        try { validateOperation(operation, canonical.snapshot.id); } catch { return reject("source_identity", "invalid_operation_identity"); }
        if (!validPurpose(operation, issued)) return reject("native_issuance", "unissued_operation_purpose");
        if ((!isSearch(operation) && operation.type !== "read_file" && operation.type !== "parse_file" &&
          operation.type !== "follow_relationship") || record.status !== "completed") {
          return reject("source_identity", "unexpected_producer_or_unfinished_record");
        }
        records.set(operation.id, record); keys.add(operation.deduplicationKey);
      }
      type PartialWindow = Partial<Window>;
      const partial = new Map<string, PartialWindow>(), selectedRounds = new Set<number>();
      const seeds: Array<{ index: number; event: Extract<InvestigationRunnerResult["trace"][number], { type: "seed_interpreted" }> }> = [];
      let summaryCount = [...records.values()].filter((r) => isSearch(r.operation) ||
        r.operation.type === "read_file" || r.operation.type === "parse_file").length;
      for (const [index, event] of result.trace.entries()) {
        if (event.type === "seed_interpreted") { seeds.push({ index, event }); summaryCount += 1; continue; }
        if (event.type !== "planner_proposal_synthesized" && event.type !== "operation_selected" &&
          event.type !== "atomic_commit" && event.type !== "operation_completed") continue;
        const record = records.get(event.operationId);
        if (!record) return reject("chronology", "trace_without_owned_record");
        const operation = record.operation;
        const frame: PartialWindow = partial.get(event.operationId) ?? {};
        if (!Number.isSafeInteger(event.round) || event.round < 1 || event.round > policy.budget.maxPlannerRounds ||
          (frame.round !== undefined && frame.round !== event.round)) return reject("chronology", "operation_round_mismatch");
        frame.round = event.round;
        if (isSearch(operation) || operation.type === "read_file" || operation.type === "parse_file") summaryCount += 1;
        if (event.type === "planner_proposal_synthesized") {
          if (frame.proposal !== undefined) return reject("duplicate_operation", "duplicate_proposal");
          if (event.operationType !== operation.type || !samePurpose(event, operation)) return reject("native_issuance", "selected_purpose_mismatch");
          frame.proposal = index;
        } else if (event.type === "operation_selected") {
          if (frame.selected !== undefined || selectedRounds.has(event.round)) return reject("duplicate_operation", "duplicate_selection");
          if (event.operationType !== operation.type) return reject("source_identity", "selected_type_mismatch");
          frame.selected = index; selectedRounds.add(event.round);
        } else if (event.type === "atomic_commit") {
          if (frame.committed !== undefined) return reject("duplicate_operation", "duplicate_commit");
          if (event.status !== "committed" || !sameIds(event.factIds, record.producedFactIds)) {
            return reject("atomic_commit", "candidate_commit_not_observed");
          }
          frame.committed = index;
        } else {
          if (frame.completed !== undefined) return reject("duplicate_operation", "duplicate_completion");
          if (event.status !== record.status || !sameIds(event.producedFactIds, record.producedFactIds) ||
            !sameIds(event.producedEntityIds, record.producedEntityIds) ||
            !sameIds(event.producedEvidenceIds, record.producedEvidenceIds)) return reject("atomic_commit", "completed_record_mismatch");
          frame.completed = index;
        }
        partial.set(event.operationId, frame);
      }
      if (summaryCount > observationLimits.summaries || seeds.length !== 1) return reject("observation_incomplete", "full_trace_limit_or_seed_count");
      const seed = seeds[0]!;
      if (!sameIds(seed.event.questionIds, issued.questionIds) || !sameIds(seed.event.hypothesisIds, issued.hypothesisIds) ||
        !orderedIds(seed.event.knowledgeGapIds, "gap-") || !orderedIds(seed.event.operationIds, "operation-") ||
        seed.event.negativeConstraintCount !== 0 || seed.event.semanticNegativeConstraintCount !== 0) {
        return reject("native_issuance", "seed_result_mismatch");
      }
      const associatedQuestions = new Set<string>();
      for (const hypothesis of result.hypotheses) {
        const gaps = result.knowledgeGaps.filter((candidate) =>
          seed.event.knowledgeGapIds.includes(candidate.id) && candidate.relatedHypothesisIds.includes(hypothesis.id));
        const gap = gaps[0];
        const question = gap && result.questions.filter((candidate) => candidate.text === gap.question);
        if (gaps.length !== 1 || !gap || !question || question.length !== 1 ||
          gap.snapshotId !== canonical.snapshot.id || !seed.event.knowledgeGapIds.includes(gap.id) ||
          !gap.relatedHypothesisIds.includes(hypothesis.id) || !gap.suggestedOperations.some((proposal) =>
            sameIds(proposal.questionIds, [question[0]!.id]) && sameIds(proposal.hypothesisIds, [hypothesis.id]))) {
          return reject("native_issuance", "native_gap_association");
        }
        associatedQuestions.add(question[0]!.id);
      }
      if (associatedQuestions.size !== issued.questionIds.length) return reject("native_issuance", "unassociated_native_question");
      let previousCompletion = seed.index, previousRound = 0;
      for (const record of result.operationRecords) {
        const w = partial.get(record.operation.id);
        if (!w || w.proposal === undefined || w.selected === undefined || w.committed === undefined ||
          w.completed === undefined || w.round === undefined || w.round <= previousRound || !(previousCompletion < w.proposal &&
          w.proposal < w.selected && w.selected < w.committed && w.committed < w.completed)) {
          return reject("chronology", "incomplete_or_nonsequential_trace");
        }
        windows.set(record.operation.id, { proposal: w.proposal, selected: w.selected, committed: w.committed,
          completed: w.completed, round: w.round });
        previousCompletion = w.completed; previousRound = w.round;
      }
      // This full-trace count includes commits independently of D6's failure-only
      // compact summaries; a false summaries flag alone proves nothing.
      ownedTraceComplete = true;
      const allReads = result.operationRecords.filter((record) => record.operation.type === "read_file");
      const read = allReads[0], readOperation = read?.operation;
      if (allReads.length !== 1 || !read || !readOperation || readOperation.type !== "read_file" ||
        readOperation.id !== bridge.id || readOperation.deduplicationKey !== bridge.deduplicationKey ||
        readOperation.path !== descriptor.normalizedPath) return reject("source_identity", "bridge_read_identity_or_count");
      const readWindow = windows.get(readOperation.id)!;
      if (result.operationRecords.some((record) => windows.get(record.operation.id)!.selected < readWindow.selected &&
        !isSearch(record.operation))) return reject("source_identity", "unexpected_earlier_producer");
      if (reads.length !== 1 || reads[0]!.fileId !== descriptor.id || reads[0]!.path !== descriptor.normalizedPath ||
        reads[0]!.descriptorFingerprint !== descriptor.contentFingerprint || reads[0]!.byteSha256 !== byteSeal ||
        reads[0]!.bytes !== bytes.length) return reject("source_identity", "reader_custody_or_duplicate");
      if (read.actualCost?.fileReads !== 1 || read.actualCost?.fileBytes !== bytes.length ||
        result.budgetState.usage.fileReads !== 1 || result.budgetState.usage.fileBytes !== bytes.length) {
        return reject("byte_accounting", "read_cost_or_usage");
      }
      const searches: SearchEdge[] = [];
      for (const record of result.operationRecords) {
        const operation = record.operation;
        if (!isSearch(operation)) continue;
        const call = searchObservations[searches.length];
        if (!call || operation.query.length > 4096) return reject("call_correlation", "search_call_missing_or_unbounded");
        searches.push({ operationType: operation.type, querySha256: digest(operation.query),
          purpose: { questionIds: [...operation.questionIds], hypothesisIds: [...operation.hypothesisIds] },
          status: record.status, committed: true, window: windows.get(operation.id)!, call });
      }
      correlatedSearchCount = searches.length;
      readView = { issued, initial: proposals.operations.map((operation) => ({
        questionIds: [...operation.questionIds], hypothesisIds: [...operation.hypothesisIds] })),
        actual: { questionIds: [...readOperation.questionIds], hypothesisIds: [...readOperation.hypothesisIds] },
        source: { snapshotId: canonical.snapshot.id, fileId: descriptor.id, path: descriptor.normalizedPath,
          fingerprint: descriptor.contentFingerprint }, selected: readWindow.selected, searches,
        callCount: searchCallCount, leadCount: storedLeadCount, searchLimit: input.plannerPolicy.searchResultLimit,
        complete: ownedTraceComplete && searchObservations.length === searchCallCount };
      const decision = readConstraints(readView);
      return decision.ok ? { ...decision, view: readView } : decision;
    }
    function checkOwnedParse(record: InvestigationOperationRecord, readCheck: LocalPurposeCheck): LocalPurposeCheck {
      if (!readCheck.ok || !readView || !result.operationRecords.includes(record) || record.status !== "completed" ||
        record.operation.type !== "parse_file" || record.operation.path !== descriptor.normalizedPath ||
        result.operationRecords.filter((item) => item.operation.type === "parse_file").length !== 1) {
        return reject("parse_predecessor", "owned_parse_or_verified_read_missing");
      }
      const predecessor = result.operationRecords.find((item) => item.operation.type === "read_file");
      const readWindow = predecessor && windows.get(predecessor.operation.id), parseWindow = windows.get(record.operation.id);
      if (!predecessor || !readWindow || !parseWindow || !result.operationRecords.includes(predecessor) ||
        predecessor.status !== "completed" || predecessor.operation.type !== "read_file" ||
        predecessor.operation.path !== record.operation.path || !samePurpose(predecessor.operation, {
          questionIds: readCheck.expectedQuestionIds, hypothesisIds: readCheck.expectedHypothesisIds })) {
        return reject("parse_predecessor", "unique_completed_read_missing");
      }
      // Own parse type/target identity was validated with every owned record;
      // it is intentionally NOT compared to the read-only bridge execution key.
      return parseConstraints(record.operation, predecessor.operation, readView.issued, readWindow.completed, parseWindow.selected);
    }
    function pureConstraintNegatives(view: ReadView): void {
      // Primitive projections only: no record/result DTO is forged or supplied
      // to Runner/ports. This control tests the kernel, not investigation custody.
      const first = view.searches[0];
      assert.ok(first, "kernel_requires_observed_search");
      const lead: ReturnType<typeof captureLead> = { snapshotId: view.source.snapshotId, entityId: view.source.fileId,
        path: view.source.path, canonicalFileId: view.source.fileId, canonicalFingerprint: view.source.fingerprint,
        snapshotMatches: true, entityMatches: true, source: null };
      const control: ReadView = { ...view, actual: first.purpose, callCount: 1, leadCount: 1,
        searches: [{ ...first, call: { ...first.call, sequence: 1, returnedLeadCount: 1, leads: [lead] } }] };
      assert.ok(readConstraints(control).ok, "primitive_kernel_control_only");
      const mustReject = (bad: ReadView, category: Category): void => {
        const decision = readConstraints(bad);
        assert.equal(decision.ok, false);
        if (!decision.ok) assert.equal(decision.category, category);
      };
      mustReject({ ...control, actual: { ...control.actual, questionIds: ["question-foreign"] } }, "native_issuance");
      mustReject({ ...control, actual: { ...control.actual, hypothesisIds: ["hypothesis-foreign"] } }, "native_issuance");
      mustReject({ ...control, leadCount: 0, searches: [{ ...control.searches[0]!,
        call: { ...control.searches[0]!.call, returnedLeadCount: 0, leads: [] } }] }, "exact_union");
      for (const badLead of [{ ...lead, snapshotId: "snapshot-foreign" }, { ...lead, entityId: "file-foreign" },
        { ...lead, path: "unrelated.ts" }, { ...lead, canonicalFingerprint: "fingerprint-foreign" }]) {
        mustReject({ ...control, searches: [{ ...control.searches[0]!,
          call: { ...control.searches[0]!.call, leads: [badLead] } }] }, "lead_admission");
      }
      mustReject({ ...control, searches: [{ ...control.searches[0]!, status: "failed" }] }, "call_correlation");
      mustReject({ ...control, searches: [{ ...control.searches[0]!, committed: false }] }, "atomic_commit");
      mustReject({ ...control, callCount: 2, leadCount: 2,
        searches: [control.searches[0]!, { ...control.searches[0]!, call: { ...control.searches[0]!.call, sequence: 2 } }] },
      "call_correlation");
      const late = control.selected + 1;
      mustReject({ ...control, searches: [{ ...control.searches[0]!, window: {
        proposal: late, selected: late + 1, committed: late + 2, completed: late + 3, round: first.window.round } }] }, "exact_union");
      mustReject({ ...control, complete: false }, "observation_incomplete");
      assert.equal(parseConstraints({ questionIds: [], hypothesisIds: [] }, first.purpose,
        view.issued, first.window.completed, view.selected).ok, false);
      assert.equal(parseConstraints(first.purpose, first.purpose, view.issued, view.selected, view.selected).ok, false);
    }
    let readCheck: OwnedReadCheck | undefined;
    const proposalIds = new Set(proposals.operations.map((o) => o.id));
    const completedReads = result.operationRecords.filter((r) => r.status === "completed" && r.operation.type === "read_file" && proposalIds.has(r.operation.id));
    assert.ok(completedReads.length > 0 && reads.length > 0, "actual_candidate_read_must_commit");
    assert.ok(result.trace.some((e) => e.type === "planner_proposal_synthesized" && e.source === "caller_seed" && proposalIds.has(e.operationId)));
    try {
      assert.ok(completedReads.every((r) => r.actualCost?.fileBytes === bytes.length));
      readCheck = checkOwnedRead();
      assert.ok(readCheck.ok, readCheck.ok ? undefined : readCheck.reason);
      pureConstraintNegatives(readCheck.view);
    } catch (assertionError: unknown) {
      const prefix = "NUMERIC_GUARD_READ_PROVENANCE_V1 ";
      try {
        try {
          const badRead = completedReads.find((record) => record.actualCost?.fileBytes !== bytes.length);
          const actual = badRead ?? completedReads[0], fileBytes = actual?.actualCost?.fileBytes;
          const badCost = badRead !== undefined;
          const failure = readCheck && !readCheck.ok ? readCheck : undefined;
          const diagnostic = !badCost && !failure ? { kind: "diagnostic_unavailable" } : {
            kind: "completed_read_provenance_failure", category: badCost ? "byte_accounting" : failure!.category,
            reason: badCost ? "read_file_bytes" : failure!.reason, expectedFileBytes: bytes.length,
            actualFileBytes: typeof fileBytes === "number" && Number.isFinite(fileBytes) ? fileBytes : "missing_or_non_numeric",
            completedBridgeReadCount: completedReads.length,
            sampleReadIndex: actual === undefined ? null : completedReads.indexOf(actual),
            expectedQuestionCount: failure?.expectedQuestionCount ?? null,
            expectedHypothesisCount: failure?.expectedHypothesisCount ?? null,
            actualQuestionCount: actual?.operation.questionIds.length ?? null,
            actualHypothesisCount: actual?.operation.hypothesisIds.length ?? null,
            searchCallCount, searchRecordCount: correlatedSearchCount,
            correlationCount: readCheck?.ok ? correlatedSearchCount : null,
            complete: ownedTraceComplete && readView !== undefined && readView.complete &&
              failure?.category !== "observation_incomplete",
            missingLink: failure?.category === "call_correlation" ? "UNRESOLVED" :
              failure?.category === "atomic_commit" ? "NOT_OBSERVED" : null };
          const line = prefix + JSON.stringify(diagnostic) + "\n";
          process.stderr.write(Buffer.byteLength(line, "utf8") <= 4096
            ? line : prefix + '{"kind":"diagnostic_limit"}\n');
        } catch {
          try { process.stderr.write(prefix + '{"kind":"diagnostic_unavailable"}\n'); } catch { /* preserve original assertion */ }
        }
      } finally {
        // D6 is observation, not VERIFIED_READ_PURPOSE/VERIFIED_PARSE_PURPOSE.
        // This whole block runs only after the read-provenance assertions fail.
        const edgePrefix = "NUMERIC_GUARD_PURPOSE_EDGE_DIAGNOSTIC ";
        try {
          const ids = (values: readonly string[]): string[] => {
            if (values.length > observationLimits.ids) observationFlags.data = true;
            return values.slice(0, observationLimits.ids).map(observedId);
          };
          type Summary = Record<string, string | number | boolean | null | string[]>;
          const summaries: Summary[] = [];
          const retain = (summary: Summary): void => {
            if (summaries.length < observationLimits.summaries) summaries.push(summary);
            if (summaries.length >= observationLimits.summaries) observationFlags.summaries = true;
          };
          const relevant = (type: string): boolean =>
            type === "search_paths" || type === "search_text" || type === "search_symbols" || type === "read_file" || type === "parse_file";
          for (const [traceIndex, event] of result.trace.entries()) {
            if (event.type === "seed_interpreted") {
              retain({ category: "trace", traceIndex, type: event.type, questionIds: ids(event.questionIds),
                hypothesisIds: ids(event.hypothesisIds), operationIds: ids(event.operationIds) });
            } else if ((event.type === "planner_proposal_synthesized" || event.type === "operation_selected") &&
              relevant(event.operationType)) {
              retain({ category: "trace", traceIndex, type: event.type, round: event.round,
                operationId: observedId(event.operationId), operationType: event.operationType,
                ...(event.type === "planner_proposal_synthesized" ? { source: event.source,
                  questionIds: ids(event.questionIds), hypothesisIds: ids(event.hypothesisIds) } : {}) });
            } else if (event.type === "operation_completed") {
              const record = result.operationRecords.find((item) => item.operation.id === event.operationId);
              if (!record) observationFlags.data = true;
              else if (relevant(record.operation.type)) retain({ category: "trace", traceIndex, type: event.type,
                round: event.round, operationId: observedId(event.operationId), status: event.status });
            }
          }
          for (const [recordIndex, record] of result.operationRecords.entries()) {
            const operation = record.operation;
            if (!relevant(operation.type)) continue;
            const proposal = proposals.operations.find((item) => item.id === operation.id);
            retain({ category: "record", recordIndex, operationId: observedId(operation.id), type: operation.type,
              status: record.status, executionKey: observedId(operation.deduplicationKey),
              questionIds: ids(operation.questionIds), hypothesisIds: ids(operation.hypothesisIds),
              ...(operation.type === "search_paths" || operation.type === "search_text" || operation.type === "search_symbols"
                ? { querySha256: queryCorrelation(operation.query) } : {}),
              ...(operation.type === "read_file" || operation.type === "parse_file" ? {
                path: observedPath(operation.path), descriptorPathMatches: operation.path === descriptor.normalizedPath,
                bridgeIdMatches: proposal !== undefined,
                bridgeExecutionKeyMatches: proposal !== undefined && proposal.deduplicationKey === operation.deduplicationKey &&
                  proposal.type === operation.type && proposal.path === operation.path,
                fileBytes: record.actualCost === undefined ? null : observedNumber(record.actualCost.fileBytes) } : {}) });
          }
          const bounded = <T>(values: readonly T[]): readonly T[] => {
            if (values.length > observationLimits.ids) observationFlags.data = true;
            return values.slice(0, observationLimits.ids);
          };
          const questions = bounded(result.questions).map((q) => ({ id: observedId(q.id), status: observedId(q.status) }));
          const hypotheses = bounded(result.hypotheses).map((h) => ({
            id: observedId(h.id), claimId: observedId(h.claimId), status: observedId(h.status) }));
          const claims = bounded(result.claims).map((c) => ({
            id: observedId(c.id), snapshotId: observedId(c.snapshotId), type: observedId(c.type), status: observedId(c.status) }));
          const bridge = bounded(proposals.associations).map((a) => ({ operationId: observedId(a.operationId),
            fileId: observedId(a.fileId), path: observedPath(a.normalizedPath), descriptorFingerprint: observedId(a.descriptorFingerprint) }));
          const invocation = { investigationId: observedId(result.investigationId),
            requestId: input.request === undefined ? null : observedId(input.request.requestId),
            snapshotId: observedId(result.snapshotId), snapshotMatches: result.snapshotId === input.snapshot.id };
          const source = { fileId: observedId(descriptor.id), path: observedPath(descriptor.normalizedPath),
            fingerprint: observedId(descriptor.contentFingerprint), snapshotId: observedId(descriptor.snapshotId) };
          const pending = searchObservations.some((call) => call.status === "pending");
          const incomplete = pending || Object.values(observationFlags).some(Boolean);
          const diagnostic = { kind: incomplete ? "observation_incomplete" : "purpose_edge_observation",
            complete: !incomplete, overflow: { ...observationFlags }, pending, invocation, source, bridge,
            questions, hypotheses, claims, searchCallCount, storedLeadCount, searchCalls: searchObservations, summaries,
            links: { nativeIssuance: result.trace.some((event) => event.type === "seed_interpreted") ? "TRACE_OBSERVED" : "NOT_OBSERVED",
              searchCallToOperation: "UNRESOLVED_COMPARE_TYPE_QUERY_HASH_SNAPSHOT_AND_ORDER",
              leadAdmission: "NOT_OBSERVED", exactMergeAncestry: "NOT_OBSERVED", purposeVerification: "NOT_PERFORMED" } };
          const line = edgePrefix + JSON.stringify(diagnostic) + "\n";
          process.stderr.write(Buffer.byteLength(line, "utf8") <= 8192 ? line
            : edgePrefix + '{"kind":"diagnostic_limit","complete":false,"purposeVerification":"NOT_PERFORMED"}\n');
        } catch {
          try { process.stderr.write(edgePrefix + '{"kind":"diagnostic_unavailable","complete":false}\n'); } catch { /* preserve original assertion */ }
        }
        throw assertionError;
      }
    }
    const parses = result.operationRecords.filter((r) => r.status === "completed" && r.operation.type === "parse_file");
    assert.equal(parses.length, 1); assert.equal(extractions.length, 1, "registry_must_not_double_parse");
    assert.ok(readCheck && readCheck.ok, "read_provenance_required_before_parse");
    const parseCheck = checkOwnedParse(parses[0]!, readCheck);
    assert.ok(parseCheck.ok, parseCheck.ok ? undefined : parseCheck.reason);
    assert.equal(parses[0]!.actualCost?.fileBytes, 0, "verified_read_cache_must_reuse_bytes");
    assert.equal(parses[0]!.actualCost?.fileReads, 0, "verified_read_cache_must_be_reused");
    assert.equal(reads.length, 1); assert.equal(result.budgetState.usage.fileBytes, bytes.length);
    assert.equal(result.budgetState.usage.parsedFiles, 1);
    for (const [used, maximum] of [["operations", "maxOperations"], ["fileReads", "maxFileReads"], ["fileBytes", "maxFileBytes"],
      ["parsedFiles", "maxParsedFiles"], ["relationshipHops", "maxRelationshipHops"], ["plannerRounds", "maxPlannerRounds"],
      ["wallTimeMs", "maxWallTimeMs"]] as const) {
      assert.ok(result.budgetState.usage[used] >= 0 && result.budgetState.usage[used] <= policy.budget[maximum]);
    }
    const numeric = result.facts.filter((f) => f.predicate === NUMERIC_GUARD_PROFILE);
    assert.equal(numeric.length, 1);
    const raw = extractions[0]!, inspection = inspectNumericGuardExtraction(raw.result)!;
    assert.equal(inspection.reason, "complete"); assert.equal(inspection.observations.length, 1);
    const observation = inspection.observations[0]!;
    // This private qualification scope owns the actual result/ports. A plain
    // completed label is never used to authenticate the source observation.
    function committed(record: InvestigationOperationRecord, fact: FactRecord): boolean {
      return result.operationRecords.includes(record) && result.facts.includes(fact) &&
        record.status === "completed" && record.operation.type === "parse_file" &&
        record.operation.id === fact.provenance.operationId && record.producedFactIds.includes(fact.id) &&
        fact.id === observation.factId && fact.source.kind === "source_span" &&
        fact.source.fileId === descriptor.id && fact.source.snapshotId === canonical.snapshot.id &&
        fact.source.contentFingerprint === descriptor.contentFingerprint;
    }
    assert.ok(committed(parses[0]!, numeric[0]!));
    for (const status of ["failed", "provisional", "completed"]) {
      // In-memory negative DTOs only. None are passed to Runner as input/history.
      assert.equal(committed({ ...parses[0]!, status } as InvestigationOperationRecord, numeric[0]!), false);
    }
    assert.equal(committed(parses[0]!, structuredClone(numeric[0]!)), false);
    const rawFact = raw.result.facts.find((f) => f.id === numeric[0]!.id)!;
    const { operationId, ...provenance } = numeric[0]!.provenance;
    assert.equal(operationId, parses[0]!.operation.id);
    assert.deepEqual({ ...numeric[0]!, provenance }, rawFact);
    assert.equal(numeric[0]!.provenance.extractorId, NUMERIC_GUARD_EXTRACTOR_ID);
    assert.equal(numeric[0]!.provenance.method, "compiler_api");
    assert.ok(numeric[0]!.source.kind === "source_span");
    assert.equal(numeric[0]!.source.path, fixturePath);
    assert.equal(observation.source.sourceTextSha256, byteSeal);
    const witness = compareTaskSourceWitnesses(parsed.objective, [{ extraction: raw.result, current: observation.source }]);
    current(); // Post-settlement diagnostic, same original request deadline.
    assert.equal(witness.status, "candidate"); assert.equal(witness.candidates[0]!.factId, numeric[0]!.id);
    assert.equal(witness.candidates[0]!.acceptance, "unaccepted_local_candidate");
    assert.equal(compareTaskSourceWitnesses(parsed.objective, [{ extraction: result, current: observation.source }]).reason, "unissued_extraction_result");
    assert.ok(result.evidence.every((e) => e.role === "context_only" && e.claimId === undefined));
    assert.ok(result.evidence.some((e) => e.factIds.includes(numeric[0]!.id) && e.role === "context_only"));
    assert.ok(result.questions.every((q) => q.status !== "answered"));
    assert.ok(!result.findings.some((f) => f.status === "confirmed"));
    assert.ok(!result.hypotheses.some((h) => h.status === "supported"));
    assert.equal(result.safeToProject, false);
    const receipt = { profile: "numeric_guard_runner_qualification/1", runnerAttempts: 1,
      snapshotId: result.snapshotId, objectiveId: parsed.objective.id, proposals: [...proposalIds],
      selected: result.trace.filter((e) => e.type === "operation_selected"), reads,
      parserCalls: extractions.length, facts: numeric.map((f) => ({ id: f.id, source: f.source, provenance: f.provenance })),
      records: result.operationRecords.map((r) => ({ id: r.operation.id, type: r.operation.type, status: r.status,
        actualCost: r.actualCost, producedFactIds: r.producedFactIds })),
      witness, stop: result.stop, usage: result.budgetState.usage, coverage: result.coverage,
      timing, cleanup,
      authority: "none", ownership: "not_established", fixtureMetadata: "truthful_sparse_inert_inventory_not_scanner_output" };
    assert.ok(Buffer.byteLength(JSON.stringify(receipt), "utf8") <= 32768, "receipt_limit");
    return receipt;
  } finally {
    clearTimeout(timer); closed = true; abort.abort();
    if (custodian && grant) {
      custodian.revoke(grant.session, grant.custody);
      cleanup.parserRevoked = custodian.state(grant.session, grant.custody) === "revoked";
    }
    assert.ok(!invoked || settled, "cleanup_requires_actual_runner_settlement");
    await assert.rejects(reader.readFile({ snapshotId: canonical.snapshot.id, fileId: descriptor.id, path: fixturePath,
      expectedFingerprint: descriptor.contentFingerprint, maxBytes: bytes.length }));
    postCloseDenied = true; assert.ok(postCloseDenied);
    cleanup.closed = closed; cleanup.postCloseDenied = postCloseDenied; cleanup.runnerSettled = settled;
    timing.elapsedMs = clock.monotonicMs() - start;
    timing.expired = expired || clock.monotonicMs() >= deadline;
    assert.ok(!timing.expired, "original_request_deadline_includes_cleanup");
  }
}

// Future guarded source audit only, NOT compiler emission or project execution.
// Closed declarations in these fixed modules are inspected without importing
// them. Explicit type-only syntax is erased under the inspected NodeNext config.
function defaultBoundarySourceAudit(): void {
  const root = new URL("../../", import.meta.url);
  const base = "contextEngineV2/adapters/extraction/";
  const expected = new Set(["typescriptJavaScriptFactExtractor.ts", "genuineTypeScriptParserAdmission.ts",
    "typescriptParserCapabilities.ts", "typescriptJavaScriptFactExtractorCore.ts", "extractionSupport.ts"]
    .map((name) => base + name).concat("contextEngineV2/domain/semanticLiteralSafety.ts"));
  function source(relative: string): string {
    assert.ok(/^[A-Za-z0-9_./-]+\.ts$/u.test(relative) && !relative.includes(".."));
    const text = readFileSync(new URL(relative, root), "utf8");
    assert.ok(Buffer.byteLength(text, "utf8") < 128 * 1024); return text;
  }
  function valueImports(text: string): string[] {
    const declarations = [...text.matchAll(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];/gmu)];
    assert.equal(declarations.length, [...text.matchAll(/^import\b/gmu)].length, "unsupported_import_form");
    assert.ok(!/^export\b[^;]*\bfrom\s+["']/gmu.test(text), "unexpected_reexport");
    const withoutTypeQueries = text.replace(/\btypeof\s+import\(["'][^"']+["']\)/gu, "");
    assert.ok(!/\bimport\s*\(|\brequire\s*\(/u.test(withoutTypeQueries), "no_dynamic_load_bypass");
    return declarations.filter((m) => {
      const binding = m[1]!.trim();
      if (/^type\s/u.test(binding)) return false;
      if (binding.startsWith("{")) {
        assert.ok(binding.endsWith("}"));
        return binding.slice(1, -1).split(",").some((s) => s.trim() && !/^type\s/u.test(s.trim()));
      }
      assert.ok(/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(binding), "unsupported_default_binding");
      return true;
    }).map((m) => m[2]!);
  }
  const config = JSON.parse(readFileSync(new URL("../tsconfig.json", root), "utf8").replace(/^\uFEFF/u, ""));
  assert.equal(config.compilerOptions.module, "NodeNext");
  assert.equal(JSON.parse(readFileSync(new URL("../package.json", root), "utf8")).type, "module");
  const seen = new Set<string>(), external = new Set<string>();
  function visit(relative: string): void {
    assert.ok(expected.has(relative), "default_path_must_not_load_numeric_profile");
    if (seen.has(relative)) return;
    seen.add(relative);
    for (const edge of valueImports(source(relative))) {
      if (!edge.startsWith(".")) { external.add(edge); continue; }
      visit(path.posix.normalize(path.posix.join(path.posix.dirname(relative), edge)).replace(/\.js$/u, ".ts"));
    }
  }
  visit(base + "typescriptJavaScriptFactExtractor.ts");
  assert.deepEqual([...seen].sort(), [...expected].sort()); assert.equal(seen.size, 6);
  assert.deepEqual([...external].sort(), ["node:crypto", "node:fs", "node:module", "node:path", "typescript"]);
  assert.deepEqual(valueImports(source(base + "optInNumericGuardExtractor.ts")), ["./numericGuardFactExtractorCore.js"]);
  assert.ok(!source(base + "genuineTypeScriptParserAdmission.ts").includes("createNumericGuardFactExtractorCore"));
  assert.ok(!source(base + "index.ts").includes("optInNumericGuardExtractor"));
  const live = source("contextEngineV2/facade/liveContextEngineRuntime.ts");
  assert.ok(!live.includes("optInNumericGuardExtractor"));
  assert.ok(live.includes("extractors: [\r\n      createTypeScriptJavaScriptFactExtractor(input.clock),\r\n      createManifestFactExtractor(input.clock),\r\n    ]"));
}

async function parserContracts(): Promise<void> {
  defaultBoundarySourceAudit(); // After the cold real Runner case, not in its lifetime.
  const { createGenuineTypeScriptParserCustodian } = await import("../adapters/extraction/genuineTypeScriptParserAdmission.js");
  const clock: ClockPort = { nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) };
  const owner = createGenuineTypeScriptParserCustodian(), grant = owner.admit();
  const native = owner.createExtractor(grant.session, grant.custody, clock);
  const numeric = createOptInNumericGuardExtractor(owner, grant.session, grant.custody, clock);
  const nativeCaps = owner.capabilities(grant.session, grant.custody);
  const numericCaps = owner.numericGuardCapabilities(grant.session, grant.custody);
  assert.deepEqual(Object.keys(nativeCaps).sort(), [...TYPESCRIPT_PARSER_FUNCTIONS, "ScriptTarget", "ScriptKind", "SyntaxKind"].sort());
  assert.deepEqual(Object.keys(numericCaps).sort(), [...NUMERIC_GUARD_PARSER_FUNCTIONS, "ScriptTarget", "ScriptKind", "SyntaxKind"].sort());
  assert.equal(numericCaps.SyntaxKind, nativeCaps.SyntaxKind);
  assert.equal(numericCaps.ScriptKind, nativeCaps.ScriptKind); assert.equal(numericCaps.ScriptTarget, nativeCaps.ScriptTarget);
  const denied = (code: string) => (e: unknown) => e instanceof Error && e.message === code;
  assert.ok(!Object.hasOwn(nativeCaps, "isIfStatement"));
  assert.equal(native.id, "typescript-javascript-fact-extractor"); assert.equal(native.version, "1");
  assert.equal(numeric.id, NUMERIC_GUARD_EXTRACTOR_ID); assert.equal(numeric.version, "1");
  const text = "export function sample(n: number) { if (n < 10) { return true; } else { return false; } }\n";
  const makeInput = (content: string): ExtractorInput => ({ snapshotId: "snapshot_contract" as ExtractorInput["snapshotId"],
    fileId: "entity_contract" as ExtractorInput["fileId"], path: "lib/beta.ts", content,
    contentFingerprint: "sha256:" + digest(content), language: "typescript" });
  try {
    const input = makeInput(text), first = await numeric.extract(input);
    const observation = inspectNumericGuardExtraction(first)!.observations[0]!;
    assert.ok(observation && observation.semantics.threshold === "10");
    assert.equal(observation.ranges.comparison.start, text.indexOf("n < 10"));
    assert.equal(text.slice(observation.ranges.thenReturn.start, observation.ranges.thenReturn.end), "return true;");
    const full = first.facts.find((f) => f.id === observation.factId)!;
    assert.ok(full.source.kind === "source_span");
    const excerpt = text.slice(observation.ranges.function.start, observation.ranges.function.end);
    assert.equal(full.source.excerptHash, "sha256:" + digest(excerpt));
    assert.equal(full.source.contentFingerprint, input.contentFingerprint);
    assert.equal(full.provenance.operationId, undefined); // direct extraction is NOT completion
    const old = await native.extract(input);
    assert.ok(old.facts.length > 0 && old.facts.every((f) => f.predicate !== NUMERIC_GUARD_PROFILE));
    const repeated = await native.extract(input);
    assert.deepEqual(repeated.entities, old.entities);
    assert.deepEqual(repeated.facts.map((f) => f.id), old.facts.map((f) => f.id)); // observedAt legitimately varies
  } finally { owner.revoke(grant.session, grant.custody); }
  await assert.rejects(numeric.extract(makeInput(text)), (e: unknown) => e instanceof Error && e.message === "parser_session_revoked");
  assert.throws(() => numeric.supports(makeInput(text)));
  assert.throws(() => createOptInNumericGuardExtractor(owner, {} as typeof grant.session, grant.custody, clock));
  assert.throws(() => owner.numericGuardCapabilities(grant.session, grant.custody), denied("parser_session_revoked"));
  for (const name of NUMERIC_GUARD_PARSER_FUNCTIONS) {
    assert.throws(() => Reflect.apply(numericCaps[name], undefined, []), denied("parser_session_revoked"));
  }
  const other = owner.admit();
  try {
    assert.throws(() => owner.numericGuardCapabilities(other.session, grant.custody), denied("parser_session_custody_invalid"));
    assert.throws(() => createOptInNumericGuardExtractor(owner, grant.session, other.custody, clock), denied("parser_session_custody_invalid"));
    const foreignOwner = createGenuineTypeScriptParserCustodian();
    assert.throws(() => createOptInNumericGuardExtractor(foreignOwner, other.session, other.custody, clock), denied("parser_session_custody_invalid"));
  } finally { owner.revoke(other.session, other.custody); }
  const expired = owner.admit(), late = createOptInNumericGuardExtractor(owner, expired.session, expired.custody, clock);
  const pending = late.extract(makeInput(text)); owner.expire(expired.session, expired.custody);
  await assert.rejects(pending, (e: unknown) => e instanceof Error && e.message === "parser_session_expired");
  assert.throws(() => late.supports(makeInput(text)), denied("parser_session_expired"));
  assert.throws(() => owner.numericGuardCapabilities(expired.session, expired.custody), denied("parser_session_expired"));
  // Reject after await even on a path that uses no parser function (byte-limit
  // rejection). This guards port lifetime separately from guarded AST callables.
  for (const mode of ["revoked", "expired"] as const) {
    const current = owner.admit(), port = createOptInNumericGuardExtractor(owner, current.session, current.custody, clock);
    const deferred = port.extract(makeInput(" ".repeat(32769)));
    if (mode === "revoked") owner.revoke(current.session, current.custody);
    else owner.expire(current.session, current.custody);
    await assert.rejects(deferred, denied("parser_session_" + mode));
  }
}

async function rejectedShapes(): Promise<void> {
  const { createGenuineTypeScriptParserCustodian } = await import("../adapters/extraction/genuineTypeScriptParserAdmission.js");
  const owner = createGenuineTypeScriptParserCustodian(), grant = owner.admit();
  const clock: ClockPort = { nowIso: () => "2026-01-01T00:00:00.000Z", monotonicMs: () => 0 }; // direct contract only, NOT Runner clock
  const extractor = createOptInNumericGuardExtractor(owner, grant.session, grant.custody, clock);
  const base = "function sample(n: number) { if (n < 10) return true; return false; }";
  const extract = (content: string) => extractor.extract({ snapshotId: "snapshot_shapes" as ExtractorInput["snapshotId"],
    fileId: "entity_shapes" as ExtractorInput["fileId"], path: "lib/gamma.ts", content,
    contentFingerprint: "sha256:" + digest(content), language: "typescript" });
  const negatives = [base.replace("n: number", "n = 0"), base.replace("n: number", "...n: number[]"),
    base.replace("n: number", "{ n }: { n: number }"), base.replace("n: number", "n?: number"),
    base.replace("n: number", "n: string"), base.replace("n: number", "n: number, m: number"),
    base.replace("n < 10", "other < 10"), base.replace("n < 10", "alias < 10").replace("{ if", "{ const alias = n; if"),
    base.replace("{ if", "{ n = 0; if"), base.replace("{ if", "{ touch(); if"), base.replace("{ if", "{ throw 1; if"),
    base.replace("{ if", "{ function nested() {} if"), base.replace("{ if", "{ const callback = () => 1; if"),
    base.replace("n < 10", "n.value < 10"), base.replace("n < 10", "+n < 10"), base.replace("n < 10", "Number(n) < 10"),
    base.replace("n < 10", "n < 10 && n > 0"), base.replace("n < 10", "n <= 10"), base.replace("function", "async function"),
    base.replace("function", "function*"), base.replace("return true", "return Boolean(1)"), base.replace("return true", "return 'true'"),
    base.replace("< 10", "< 1e1"), base.replace("< 10", "< 0xA"), base.replace("< 10", "< -0"), base.replace("< 10", "< Infinity"),
    base.replace("< 10", "< (10)"), base.replace("{ if", "{ try { if").replace("return false; }", "return false; } finally {} }"),
    "// n < 10 returns true otherwise false\nfunction sample(n: number) { return false; }",
    "function sample(n: number) { const label = 'if n < 10 return true'; return false; }", "function broken( {",
    base + "\n" + base, "const sample = (n: number) => n < 10;" ];
  try {
    for (const content of negatives) {
      const result = await extract(content);
      assert.equal(result.facts.filter((f) => f.predicate === NUMERIC_GUARD_PROFILE).length, 0, "unsupported_shape_must_not_emit_behavior");
    }
    for (const [content, reason] of [[" ".repeat(32769), "source_byte_limit"],
      [Array.from({ length: 33 }, (_, i) => `const x${i} = 0;`).join("\n"), "declaration_limit"],
      ["const values = [" + "0,".repeat(4200) + "];", "ast_node_limit"],
      [Array.from({ length: 17 }, (_, i) => base.replace("sample", `sample${i}`)).join("\n"), "observation_limit"]] as const) {
      const result = await extract(content);
      assert.equal(inspectNumericGuardExtraction(result)!.reason, reason); assert.equal(result.facts.length, 0);
      assert.ok(inspectNumericGuardExtraction(result)!.examinedNodes <= 4096);
    }
    // Source-backed count for the pinned parser's forEachChild visitors:
    // SourceFile + VariableStatement + declaration list + declaration + identifier
    // + array literal + EOF token = 7; each decimal element contributes one node.
    // Unsupported const syntax is NOT a positive behavior witness.
    const array = (elements: number) => "const values = [" + "0,".repeat(elements) + "];";
    const exact = await extract(array(4089)), exactInspection = inspectNumericGuardExtraction(exact)!;
    assert.equal(exactInspection.reason, "complete"); assert.equal(exactInspection.examinedNodes, 4096);
    assert.equal(exact.facts.length, 0); assert.equal(exactInspection.observations.length, 0);
    const overflow = await extract(array(4090)), overflowInspection = inspectNumericGuardExtraction(overflow)!;
    assert.equal(overflowInspection.reason, "ast_node_limit"); assert.equal(overflowInspection.examinedNodes, 4096);
    assert.equal(overflow.facts.length, 0); assert.equal(overflow.entities.length, 0); assert.equal(overflowInspection.observations.length, 0);
    const interrupted = await extract(base + "\n" + array(4090));
    assert.equal(inspectNumericGuardExtraction(interrupted)!.reason, "ast_node_limit");
    assert.equal(interrupted.facts.length, 0); assert.equal(inspectNumericGuardExtraction(interrupted)!.observations.length, 0);
  } finally { owner.revoke(grant.session, grant.custody); }
}

async function main(): Promise<void> {
  // Cold integration first; includes its parser admission in the original deadline.
  const receipt = await runnerQualification();
  process.stdout.write("PASS 01 actual qualified read extraction commit and context-only candidate\n");
  await parserContracts(); process.stdout.write("PASS 02 explicit parser custody and default profile compatibility\n");
  await rejectedShapes(); process.stdout.write("PASS 03 unsupported source shapes and work limits abstain\n");
  process.stdout.write("NUMERIC_GUARD_RUNNER_QUALIFICATION_RECEIPT " + JSON.stringify(receipt) + "\n");
  process.stdout.write("numeric_guard_runner_qualification_complete 3/3\n");
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--separately-authorized-numeric-guard-runner-qualification-test") {
    process.stderr.write("separate_owner_authorization_required\n"); process.exitCode = 1;
  } else main().catch((reason: unknown) => {
    const prefix = "NUMERIC_GUARD_FAILURE_DIAGNOSTIC ";
    try {
      const clip = (value: unknown, limit: number): string => typeof value === "string" ? value.slice(0, limit) : "";
      const diagnostic = reason instanceof Error
        ? { kind: "error", name: clip(reason.name, 64), message: clip(reason.message, 256),
            frames: clip(reason.stack, 8192).split(/\r?\n/u).filter((line) => /^[ \t]*at[ \t]/u.test(line))
              .slice(0, 8).map((line) => line.slice(0, 256)) }
        : { kind: "non_error", type: typeof reason };
      let json = JSON.stringify(diagnostic);
      if (Buffer.byteLength(prefix + json + "\n", "utf8") > 4096 && "frames" in diagnostic) {
        diagnostic.frames = [];
        json = JSON.stringify(diagnostic);
      }
      process.stderr.write(Buffer.byteLength(prefix + json + "\n", "utf8") <= 4096
        ? prefix + json + "\n"
        : prefix + '{"kind":"diagnostic_limit"}\n');
    } catch {
      process.stderr.write(prefix + '{"kind":"diagnostic_unavailable"}\n');
    }
    process.stderr.write("numeric_guard_runner_qualification_failed\n");
    process.exitCode = 1;
  });
}
