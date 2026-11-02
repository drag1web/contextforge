import { createHash } from "node:crypto";
import { isProxy } from "node:util/types";
import { createGenuineTypeScriptParserCustodian } from "../adapters/extraction/genuineTypeScriptParserAdmission.js";
import { createNumericGuardFactExtractorCore, inspectNumericGuardExtraction } from "../adapters/extraction/numericGuardFactExtractorCore.js";
import { createTypeScriptJavaScriptFactExtractorCore } from "../adapters/extraction/typescriptJavaScriptFactExtractorCore.js";
import type { TypeScriptParserCapabilities, NumericGuardParserCapabilities } from "../adapters/extraction/typescriptParserCapabilities.js";
import { createNumericDecisionFactExtractorCore, inspectNumericDecisionExtraction, matchNumericDecisionWitness,
  NUMERIC_DECISION_PROFILE, type NumericDecisionObservation } from "../adapters/extraction/numericDecisionFactExtractorCore.js";
import { parseNumericDecisionObjective, NUMERIC_DECISION_OBJECTIVE_PROFILE, type NumericDecisionObjective } from "../application/numericDecisionObjective.js";
import { parseNumericDecisionDiscoveryObjective, matchNumericDecisionDiscovery, NUMERIC_DECISION_DISCOVERY_PROFILE,
  type NumericDecisionDiscoveryObjective, type NumericDecisionDiscoveryRelevance, type NumericDecisionDiscoveryMatch } from "../application/numericDecisionDiscoveryObjective.js";
import { createFactExtractorRegistry } from "../adapters/extraction/factExtractorRegistry.js";
import { createInMemoryKnowledgeGraphStore } from "../adapters/knowledge/inMemoryKnowledgeGraphStore.js";
import { createInvestigationRunner } from "../application/investigationRunner.js";
import { parseTaskBehaviorObjective } from "../application/taskBehaviorObjective.js";
import { compareTaskSourceWitnesses } from "../application/sourceBehaviorWitness.js";
import { validateOperation } from "../application/operationIdentity.js";
import { createDeterministicInvestigationPlanner, resolveExplicitRelativeImport } from "../application/deterministicInvestigationPlanner.js";
import { isSecretLikePath } from "../../selection/safetyPolicy.js";
import { stableSerialize, sortedUnique } from "../domain/investigationDomainSupport.js";
import type { InvestigationOperation, InvestigationOperationRecord } from "../contracts/index.js";
import type { ExtractionResult, ExtractorInput, FactExtractorPort } from "../ports/factExtractorPort.js";
import type { InvestigationRunnerDependencies, InvestigationRunnerInput, InvestigationRunnerResult,
  RunnerOwnedAdmission, DeterministicInvestigationSeed, InvestigationRunnerTraceEvent,
  DeterministicPlannerState, NumericNavigationProjection } from "../application/investigationRunnerTypes.js";
import type { TaskBehaviorObjective } from "../application/taskBehaviorObjective.js";
import type { TaskSourceWitnessCandidate } from "../application/sourceBehaviorWitness.js";
import type { GenuineParserIdentity } from "../adapters/extraction/genuineTypeScriptParserAdmission.js";
import { createSourceSpan, type SourceOffsets } from "../adapters/extraction/extractionSupport.js";
import { canonicalFiniteDecimal } from "../application/taskBehaviorObjective.js";
import type { NumericDiscoveryCitation, NumericDiscoveryPreview, NumericDiscoveryPreviewObservation } from "../application/numericDiscoveryPreview.js";

export interface OwnedNumericWitnessRunnerOptions {
  clock: InvestigationRunnerDependencies["clock"];
  cancellation: InvestigationRunnerDependencies["cancellation"];
  repositoryReader: InvestigationRunnerDependencies["repositoryReader"];
  repositorySearch: InvestigationRunnerDependencies["repositorySearch"];
  signal?: AbortSignal;
}
export interface OwnedNumericNavigationCandidate {
  readonly profile: "request_owned_numeric_navigation/1";
  readonly requestId: string;
  readonly investigationId: string;
  readonly snapshotId: string;
  readonly objectiveId: string;
  readonly originalTaskSha256: string;
  readonly normalizedTaskSha256: string;
  readonly runnerTaskSha256: string;
  readonly source: TaskSourceWitnessCandidate["source"];
  readonly producer: TaskSourceWitnessCandidate["producer"];
  readonly parser: GenuineParserIdentity;
  readonly factId: string;
  readonly definitionFactId: string;
  readonly readOperationId: string;
  readonly parseOperationId: string;
  readonly readExecutionKey: string;
  readonly parseExecutionKey: string;
  readonly questionIds: readonly string[];
  readonly hypothesisIds: readonly string[];
  readonly semantics: TaskSourceWitnessCandidate["semantics"];
  readonly acceptance: "unaccepted_local_candidate";
  readonly authority: "none";
  readonly owner: "not_established";
  readonly nativeEvidence: "not_promoted";
}
export interface OwnedNumericWitnessRun {
  readonly investigation: InvestigationRunnerResult;
  /** Immutable historical summaries, NOT live/transferable admission tokens. */
  readonly candidates: readonly OwnedNumericNavigationCandidate[];
  readonly refusals: readonly string[];
  readonly parserCalls: number;
  readonly closed: true;
  readonly parserRevoked: true;
  readonly navigation?: Readonly<{ astParses: number; relationshipFacts: number; projections: number }>;
}
export interface OwnedNumericDecisionCandidate extends Omit<OwnedNumericNavigationCandidate, "profile" | "producer" | "semantics"> {
  readonly profile: "request_owned_numeric_decision_navigation/1";
  readonly producer: NumericDecisionObservation["producer"];
  readonly semantics: NumericDecisionObservation["semantics"];
  readonly ranges: NumericDecisionObservation["ranges"];
}
export interface OwnedNumericDecisionRun extends Omit<OwnedNumericWitnessRun, "candidates"> {
  readonly candidates: readonly OwnedNumericDecisionCandidate[];
}
export interface OwnedNumericDiscoveryCandidate extends OwnedNumericDecisionCandidate {
  readonly objectiveProfile: typeof NUMERIC_DECISION_DISCOVERY_PROFILE;
  readonly discovery: NumericDecisionDiscoveryRelevance;
}
export interface OwnedNumericDiscoveryRun extends Omit<OwnedNumericDecisionRun, "candidates"> {
  readonly candidates: readonly OwnedNumericDiscoveryCandidate[];
}
export interface OwnedNumericDiscoveryPreviewRun extends OwnedNumericDiscoveryRun {
  readonly preview: NumericDiscoveryPreview;
}
interface OwnedRunnerControl { revoke(): void; isLiveCandidate(value: unknown): boolean }
type BooleanRunner = OwnedRunnerControl & { run(input: InvestigationRunnerInput, originalTask: string): Promise<OwnedNumericWitnessRun> };
type DecisionRunner = OwnedRunnerControl & { run(input: InvestigationRunnerInput, originalTask: string): Promise<OwnedNumericDecisionRun> };
type DiscoveryRunner = OwnedRunnerControl & { run(input: InvestigationRunnerInput, originalTask: string): Promise<OwnedNumericDiscoveryRun> };
type DiscoveryPreviewRunner = OwnedRunnerControl & { run(input: InvestigationRunnerInput, originalTask: string): Promise<OwnedNumericDiscoveryPreviewRun> };
type AnyOwnedCandidate = OwnedNumericNavigationCandidate | OwnedNumericDecisionCandidate | OwnedNumericDiscoveryCandidate;
type OwnedObjective = TaskBehaviorObjective | NumericDecisionObjective | NumericDecisionDiscoveryObjective;
const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function fail(code: string): never { throw new Error(code); }
const same = (a: unknown, b: unknown): boolean => stableSerialize(a) === stableSerialize(b);
const exactIds = (a: readonly string[], b: readonly string[]): boolean =>
  same(a, sortedUnique(a)) && same(b, sortedUnique(b)) && same(a, b);
type Commit = Parameters<RunnerOwnedAdmission["completed"]>[0];

/** Private per-run state. No module-global issuer, caller custodian, detached
 * result/admission API, public mint method, new clock or independent timer.
 * This assembly itself selects and verifies the installed genuine TS runtime.
 */
class RequestScope {
  readonly #custodian = createGenuineTypeScriptParserCustodian();
  readonly #grant = this.#custodian.admit();
  readonly #captures = new Map<string, { input: ExtractorInput; result: ExtractionResult }>();
  readonly #relationships = new Map<string, ExtractionResult>();
  readonly #contributors: Array<{ operation: InvestigationOperation; searchId: string }> = [];
  readonly #ownedRecords = new Set<InvestigationOperationRecord>();
  readonly #navigationTargets = new Map<string, { candidate: AnyOwnedCandidate; relationshipFactId: string; fingerprint: string }>();
  readonly #navigationReads = new Set<InvestigationOperationRecord>();
  readonly #live = new Set<object>();
  readonly #summaries: AnyOwnedCandidate[] = [];
  readonly #refusals = new Set<string>();
  #previewCapture: { observation: NumericDiscoveryPreviewObservation; facts: readonly string[]; deadline: number } | undefined;
  #previewCitationInvalid = false;
  #input: InvestigationRunnerInput | undefined;
  #seed: DeterministicInvestigationSeed | undefined;
  #closed = false;
  #calls = 0;
  #astParses = 0;
  #relationshipFacts = 0;
  #projections = 0;
  readonly extractor: FactExtractorPort;
  readonly hooks: RunnerOwnedAdmission;
  constructor(readonly options: OwnedNumericWitnessRunnerOptions, readonly objective: OwnedObjective, readonly continuation = false, readonly previewEnabled = false) {
    let core: FactExtractorPort;
    try {
      this.active();
      core = this.semanticCore(this.#custodian.numericGuardCapabilities(this.#grant.session, this.#grant.custody));
    } catch (error) { this.close(); throw error; }
    this.extractor = Object.freeze({ id: core.id, version: core.version,
      supports: (input: ExtractorInput) => { this.active(); return core.supports(input); },
      extract: async (input: ExtractorInput) => {
        this.active();
        if (!this.#input || input.snapshotId !== this.#input.snapshot.id || this.#calls >= 7 ||
          this.#captures.has(input.fileId)) fail("numeric_admission_capture_bounds_or_identity");
        this.#calls += 1;
        const captured = { ...input };
        const extracted: { numeric: ExtractionResult; relationships?: ExtractionResult } = this.continuation
          ? await this.extractNavigation(input) : { numeric: await core.extract(input) };
        const result = extracted.numeric; // Original issuance, BEFORE registry clone.
        this.active();
        if (this.inspectSemantic(result)?.reason === "complete") {
          this.#captures.set(input.fileId, { input: captured, result });
        } else this.refuse("incomplete_extraction");
        if (extracted.relationships) {
          this.#relationships.set(input.fileId, extracted.relationships);
          this.#relationshipFacts += extracted.relationships.facts.filter((f) => f.kind === "relation" && f.predicate === "imports").length;
          return { entities: [...result.entities, ...extracted.relationships.entities], facts: [...result.facts, ...extracted.relationships.facts],
            limitations: [...result.limitations, ...extracted.relationships.limitations] };
        }
        return result; // Registry and source boundary still clone/validate.
      },
    });
    this.hooks = Object.freeze({ begin: (input, seed) => this.begin(input, seed),
      completed: (event) => this.completed(event), close: () => this.close(),
      ...(continuation ? { planner: createDeterministicInvestigationPlanner((state) => this.projectNavigation(state)) } : {}) } satisfies RunnerOwnedAdmission);
  }
  private semanticCore(capabilities: NumericGuardParserCapabilities): FactExtractorPort {
    return this.objective.profile === NUMERIC_DECISION_OBJECTIVE_PROFILE || this.objective.profile === NUMERIC_DECISION_DISCOVERY_PROFILE
      ? createNumericDecisionFactExtractorCore(this.options.clock, capabilities)
      : createNumericGuardFactExtractorCore(this.options.clock, capabilities);
  }
  private inspectSemantic(result: unknown) {
    return this.objective.profile === NUMERIC_DECISION_OBJECTIVE_PROFILE || this.objective.profile === NUMERIC_DECISION_DISCOVERY_PROFILE
      ? inspectNumericDecisionExtraction(result) : inspectNumericGuardExtraction(result);
  }
  private async extractNavigation(input: ExtractorInput): Promise<{ numeric: ExtractionResult; relationships?: ExtractionResult }> {
    const numeric = this.#custodian.numericGuardCapabilities(this.#grant.session, this.#grant.custody);
    const native = this.#custodian.capabilities(this.#grant.session, this.#grant.custody);
    let parsed: { args: Parameters<TypeScriptParserCapabilities["createSourceFile"]>; value: ReturnType<TypeScriptParserCapabilities["createSourceFile"]> } | undefined;
    const createSourceFile: TypeScriptParserCapabilities["createSourceFile"] = (...args) => {
      this.active();
      if (parsed) {
        if (args.length !== parsed.args.length || args.some((value, index) => value !== parsed!.args[index])) fail("numeric_navigation_parser_input_mismatch");
        return parsed.value; // Same genuine AST; no second parse/identity reconstruction.
      }
      const value = numeric.createSourceFile(...args); this.#astParses += 1;
      parsed = { args, value }; return value;
    };
    try {
      const result = await this.semanticCore(Object.freeze({ ...numeric, createSourceFile })).extract(input);
      this.active();
      // The numeric source/node/declaration/observation ceilings apply first.
      if (this.inspectSemantic(result)?.reason !== "complete") return { numeric: result };
      const relationships = await createTypeScriptJavaScriptFactExtractorCore(this.options.clock, Object.freeze({ ...native, createSourceFile })).extract(input);
      this.active();
      if (relationships.limitations.some((l) => l.code === "syntax_error" || l.code === "partial_parse" || l.code === "extractor_failure")) return { numeric: result };
      return { numeric: result, relationships };
    } finally { parsed = undefined; }
  }
  private active(): void {
    if (this.#closed || this.options.signal?.aborted || this.options.cancellation.isCancellationRequested() ||
      (this.#input?.deadlineMonotonicMs !== undefined && this.options.clock.monotonicMs() >= this.#input.deadlineMonotonicMs)) {
      this.close();
      fail("numeric_admission_closed_or_cancelled");
    }
    this.#custodian.capabilities(this.#grant.session, this.#grant.custody);
  }
  private refuse(reason: string): void { if (this.#refusals.size < 20) this.#refusals.add(reason); }
  private begin(input: InvestigationRunnerInput, seed: DeterministicInvestigationSeed): void {
    this.active();
    const request = input.request;
    const parsed = request && (this.objective.profile === NUMERIC_DECISION_DISCOVERY_PROFILE
      ? parseNumericDecisionDiscoveryObjective(request.task.normalizedTask) : this.objective.profile === NUMERIC_DECISION_OBJECTIVE_PROFILE
        ? parseNumericDecisionObjective(request.task.normalizedTask) : parseTaskBehaviorObjective(request.task.normalizedTask));
    if (this.#input || !request || !parsed || parsed.status !== "accepted" || parsed.objective.id !== this.objective.id ||
      request.purpose !== input.purpose || request.snapshot.id !== input.snapshot.id || !same(request.snapshot, input.snapshot) ||
      !same(request.budget, input.budget) ||
      request.explicitTargets.length || request.negativeConstraints.length || input.snapshot.files.length > 1024 ||
      input.budget.maxOperations > 20 || input.budget.maxParsedFiles > 7 || input.budget.maxConcurrentOperations !== 1 ||
      input.budget.maxFileReads > 8 || input.budget.maxFileBytes > 512000 || input.budget.maxRelationshipHops > 12 ||
      input.budget.maxPlannerRounds > 10 || input.budget.maxWallTimeMs > 1500 ||
      input.plannerPolicy.maxOperationsPerRound !== 1 || input.deadlineMonotonicMs === undefined ||
      input.deadlineMonotonicMs - this.options.clock.monotonicMs() > 1750 ||
      [input.questions, input.hypotheses, input.claims, input.entities, input.facts, input.evidence,
        input.findings, input.contradictions, input.knowledgeGaps].some((values) => values.length) ||
      input.operationCandidates.some((op) => op.type !== "read_file" || op.questionIds.length || op.hypothesisIds.length)) {
      fail("numeric_admission_request_binding");
    }
    // This version proves uniqueness over one complete source file, not an
    // unexamined repository. Never admit the first of several unknown files.
    if (this.objective.profile === NUMERIC_DECISION_DISCOVERY_PROFILE &&
      (input.snapshot.files.length !== 1 || !/\.(?:ts|tsx|mts|cts)$/u.test(input.snapshot.files[0]!.normalizedPath))) fail("numeric_discovery_scope_not_closed");
    this.#input = input; this.#seed = seed;
  }
  private committed(event: Commit): boolean {
    const id = event.record.operation.id;
    const selected = event.trace.filter((e): e is Extract<InvestigationRunnerTraceEvent, { type: "operation_selected" }> => e.type === "operation_selected" && e.operationId === id);
    const commits = event.trace.filter((e): e is Extract<InvestigationRunnerTraceEvent, { type: "atomic_commit" }> => e.type === "atomic_commit" && e.operationId === id);
    const completed = event.trace.filter((e): e is Extract<InvestigationRunnerTraceEvent, { type: "operation_completed" }> => e.type === "operation_completed" && e.operationId === id);
    return event.records.includes(event.record) && event.records.filter((r) => r.operation.id === id).length === 1 &&
      event.record.status === "completed" && selected.length === 1 && commits.length === 1 && completed.length === 1 &&
      commits[0]!.type === "atomic_commit" && commits[0]!.status === "committed" &&
      completed[0]!.type === "operation_completed" && completed[0]!.status === "completed" &&
      selected[0]!.round === commits[0]!.round && commits[0]!.round === completed[0]!.round &&
      event.trace.indexOf(selected[0]!) < event.trace.indexOf(commits[0]!) &&
      event.trace.indexOf(commits[0]!) < event.trace.indexOf(completed[0]!) &&
      same(commits[0]!.factIds, event.record.producedFactIds) && same(completed[0]!.producedFactIds, event.record.producedFactIds);
  }
  private completed(event: Commit): void {
    this.active();
    if (event.input !== this.#input || !this.#seed || event.records.length > 20 || event.trace.length > 512 ||
      !this.committed(event)) { this.refuse("uncommitted_or_foreign_operation"); return; }
    const operation = validateOperation(event.record.operation, event.input.snapshot.id);
    this.#ownedRecords.add(event.record);
    if (operation.type === "read_file") {
      const target = event.input.snapshot.files.find((file) => file.normalizedPath === operation.path);
      const binding = target && this.#navigationTargets.get(target.id);
      // An actual selected/committed read plus a private issued binding, not a
      // caller label or copied record, is the predecessor for continuation parse.
      if (target && binding && this.isLive(binding.candidate) && target.contentFingerprint === binding.fingerprint &&
        exactIds(operation.questionIds, binding.candidate.questionIds) && exactIds(operation.hypothesisIds, binding.candidate.hypothesisIds) &&
        event.record.actualCost?.fileReads === 1 && event.record.actualCost.fileBytes === target.sizeBytes &&
        event.trace.some((entry) => entry.type === "planner_proposal_synthesized" && entry.operationId === operation.id && entry.source === "numeric_navigation")) {
        this.#navigationReads.add(event.record);
      }
      return;
    }
    if (operation.type === "search_paths" || operation.type === "search_text" || operation.type === "search_symbols") {
      // Not Q/H membership alone: the built-in interpreter actually issued this
      // exact execution target for this fully consumed current request. Caller
      // seeds cannot contain searches, purpose, facts or a substitute planner.
      const issued = this.#seed.operationCandidates.filter((op) => op.type === operation.type &&
        op.id === operation.id && op.deduplicationKey === operation.deduplicationKey);
      const q = sortedUnique(issued.flatMap((op) => op.questionIds));
      const h = sortedUnique(issued.flatMap((op) => op.hypothesisIds));
      if (!issued.length || !operation.questionIds.length || !exactIds(operation.questionIds, q) || !exactIds(operation.hypothesisIds, h)) {
        this.refuse("search_purpose_not_issued_for_target"); return;
      }
      for (const raw of event.committedCandidates) {
        const candidate = validateOperation(raw, event.input.snapshot.id);
        if (candidate.type !== "read_file" || !exactIds(candidate.questionIds, q) || !exactIds(candidate.hypothesisIds, h) ||
          !event.input.snapshot.files.some((file) => file.normalizedPath === candidate.path && file.readable && file.secretRisk === "none")) {
          this.refuse("search_candidate_binding"); continue;
        }
        if (this.#contributors.length >= 80) { fail("numeric_admission_contributor_bounds"); }
        // This is the real admitted candidate edge, after Runner search-result
        // validation AND atomic candidate commitment, not reconstructed leads.
        this.#contributors.push({ operation: candidate, searchId: operation.id });
      }
      return;
    }
    if (operation.type !== "parse_file") return;
    const file = event.input.snapshot.files.find((file) => file.normalizedPath === operation.path);
    const raw = file && this.#captures.get(file.id);
    const read = event.verifiedWholeFileRead;
    if (!file || !raw || !read || read.snapshotId !== event.input.snapshot.id || read.fileId !== file.id ||
      read.path !== file.normalizedPath || read.contentFingerprint !== file.contentFingerprint || read.startLine !== 1 ||
      read.bytesRead !== Buffer.byteLength(read.content, "utf8") || read.bytesRead !== file.sizeBytes ||
      raw.input.snapshotId !== read.snapshotId || raw.input.fileId !== read.fileId || raw.input.path !== read.path ||
      raw.input.contentFingerprint !== read.contentFingerprint || raw.input.content !== read.content || sha(raw.input.content) !== sha(read.content)) {
      this.refuse("source_identity_or_byte_digest"); return;
    }
    const predecessors = event.records.filter((r) => this.#ownedRecords.has(r) && r.status === "completed" &&
      r.operation.type === "read_file" && r.operation.path === operation.path && event.records.indexOf(r) < event.records.indexOf(event.record));
    if (predecessors.length !== 1) { this.refuse("read_predecessor"); return; }
    const predecessor = predecessors[0]!;
    const contributors = this.#contributors.filter((c) => c.operation.deduplicationKey === predecessor.operation.deduplicationKey &&
      c.operation.id === predecessor.operation.id && c.operation.type === "read_file" && c.operation.path === operation.path &&
      event.records.some((r) => this.#ownedRecords.has(r) && r.operation.id === c.searchId && event.records.indexOf(r) < event.records.indexOf(predecessor)));
    const q = sortedUnique(contributors.flatMap((c) => c.operation.questionIds));
    const h = sortedUnique(contributors.flatMap((c) => c.operation.hypothesisIds));
    const behaviorPurpose = this.#seed.rationale.some((r) =>
      r.operationIds.some((id) => contributors.some((c) => c.searchId === id)) &&
      r.questionIds.some((id) => q.includes(id) && this.#seed!.questions.some((question) => question.id === id && question.category === "behavior")) &&
      r.hypothesisIds.some((id) => h.includes(id) && this.#seed!.hypotheses.some((hypothesis) => hypothesis.id === id &&
        this.#seed!.claims.some((claim) => claim.id === hypothesis.claimId && claim.snapshotId === event.input.snapshot.id && claim.type === "behavior"))));
    if (!contributors.length || !behaviorPurpose || !exactIds(predecessor.operation.questionIds, q) ||
      !exactIds(predecessor.operation.hypothesisIds, h) || !exactIds(operation.questionIds, q) || !exactIds(operation.hypothesisIds, h)) {
      this.refuse("task_purpose_or_exact_inheritance"); return;
    }
    if (predecessor.actualCost?.fileBytes !== read.bytesRead || predecessor.actualCost.fileReads !== 1 ||
      event.record.actualCost?.fileReads !== 0 || event.record.actualCost.fileBytes !== 0 || event.record.actualCost.parsedFiles !== 1) {
      this.refuse("operation_accounting"); return;
    }
    const inspection = this.inspectSemantic(raw.result);
    const source = inspection?.observations[0]?.source;
    if (!source || source.sourceTextSha256 !== sha(read.content) || source.sourceBytes !== read.bytesRead) {
      this.refuse("source_identity_or_byte_digest"); return;
    }
    let matched: TaskSourceWitnessCandidate | NumericDecisionObservation | undefined;
    let discovery: Extract<NumericDecisionDiscoveryMatch, { status: "match" }> | undefined;
    if (this.objective.profile === NUMERIC_DECISION_DISCOVERY_PROFILE) {
      const match = matchNumericDecisionDiscovery(this.objective, raw.result, source, raw.input.content, this.#relationships.get(file.id));
      if (match.status !== "match") { this.refuse(match.reason); return; }
      discovery = match; matched = match.observation;
      // Caller context is useful only when its actual original AST facts also
      // survived this same Runner parse's atomic commitment, not a copied DTO.
      for (const id of match.relevance.contextFactIds) {
        const original = this.#relationships.get(file.id)?.facts.find((fact) => fact.id === id);
        const facts = event.facts.filter((fact) => fact.id === id);
        if (!original || facts.length !== 1 || !event.record.producedFactIds.some((factId) => factId === id)) { this.refuse("discovery_context_not_committed"); return; }
        const fact = facts[0]!, { operationId, ...provenance } = fact.provenance;
        if (operationId !== operation.id || fact.status !== "active" || !same({ ...fact, provenance }, original)) { this.refuse("discovery_context_lineage"); return; }
      }
    } else if (this.objective.profile === NUMERIC_DECISION_OBJECTIVE_PROFILE) {
      matched = matchNumericDecisionWitness(this.objective, raw.result, source);
    } else {
      const match = compareTaskSourceWitnesses(this.objective, [{ extraction: raw.result, current: source }]);
      if (match.status === "candidate" && match.candidates.length === 1) matched = match.candidates[0];
    }
    if (!matched) { this.refuse("no_unique_semantic_match"); return; }
    const witness = matched;
    for (const id of [witness.factId, witness.definitionFactId]) {
      const facts = event.facts.filter((f) => f.id === id);
      const original = raw.result.facts.find((f) => f.id === id);
      if (facts.length !== 1 || !original || !event.record.producedFactIds.some((producedId) => producedId === id)) { this.refuse("fact_not_committed"); return; }
      const fact = facts[0]!;
      const { operationId, ...provenance } = fact.provenance;
      if (operationId !== operation.id || !same({ ...fact, provenance }, original) || fact.status !== "active" ||
        fact.source.kind !== "source_span" || fact.source.snapshotId !== read.snapshotId || fact.source.fileId !== read.fileId ||
        fact.source.path !== read.path || fact.source.contentFingerprint !== read.contentFingerprint) {
        this.refuse("fact_lineage_or_producer"); return;
      }
    }
    if (this.#summaries.length >= 16 || this.#summaries.some((c) => c.factId === witness.factId)) { fail("numeric_admission_candidate_bounds"); }
    this.active();
    const shared = {
      requestId: event.input.request!.requestId, investigationId: event.input.investigationId, snapshotId: event.input.snapshot.id,
      objectiveId: this.objective.id, originalTaskSha256: this.objective.originalRequestSha256,
      normalizedTaskSha256: this.objective.normalizedRequestSha256, runnerTaskSha256: sha(event.input.request!.task.normalizedTask),
      source: witness.source, parser: this.#grant.identity,
      factId: witness.factId, definitionFactId: witness.definitionFactId,
      readOperationId: predecessor.operation.id, parseOperationId: operation.id,
      readExecutionKey: predecessor.operation.deduplicationKey, parseExecutionKey: operation.deduplicationKey,
      questionIds: q, hypothesisIds: h,
      acceptance: "unaccepted_local_candidate" as const, authority: "none" as const, owner: "not_established" as const, nativeEvidence: "not_promoted" as const };
    let discoveryCandidate: OwnedNumericDiscoveryCandidate | undefined;
    const candidate: AnyOwnedCandidate = discovery
      ? (discoveryCandidate = freeze<OwnedNumericDiscoveryCandidate>({ ...shared, profile: "request_owned_numeric_decision_navigation/1",
        producer: discovery.observation.producer, semantics: discovery.observation.semantics, ranges: discovery.observation.ranges,
        objectiveProfile: NUMERIC_DECISION_DISCOVERY_PROFILE, discovery: discovery.relevance }))
      : witness.profile === NUMERIC_DECISION_PROFILE
      ? freeze<OwnedNumericDecisionCandidate>({ ...shared, profile: "request_owned_numeric_decision_navigation/1",
        producer: witness.producer, semantics: witness.semantics, ranges: witness.ranges })
      : freeze<OwnedNumericNavigationCandidate>({ ...shared, profile: "request_owned_numeric_navigation/1",
        producer: witness.producer, semantics: witness.semantics });
    this.#live.add(candidate); this.#summaries.push(candidate);
    if (this.previewEnabled && discoveryCandidate !== undefined) this.capturePreview(discoveryCandidate, raw.input, event);
  }
  /** Only called after original issuance/session/read/purpose/atomic-commit
   * admission above. No caller-supplied report or citation enters this method. */
  private capturePreview(candidate: OwnedNumericDiscoveryCandidate, input: ExtractorInput, event: Commit): void {
    this.active();
    const content = input.content, ranges = candidate.ranges, source = candidate.source;
    const valid = (range: Readonly<SourceOffsets>) => Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) &&
      range.start >= 0 && range.end > range.start && range.end <= content.length &&
      range.start >= ranges.function.start && range.end <= ranges.function.end;
    const context = { input, extractorId: candidate.producer.id, extractorVersion: candidate.producer.version,
      method: candidate.producer.method, observedAt: this.options.clock.nowIso() };
    const citation = (range: Readonly<SourceOffsets>): NumericDiscoveryCitation => {
      const span = createSourceSpan(context, range);
      return { source, offsets: { unit: "utf16_code_units", start: range.start, end: range.end, endExclusive: true },
        coordinates: { unit: "one_based_utf16_columns", startLine: span.startLine, startColumn: span.startColumn,
          endLine: span.endLine, endColumn: span.endColumn, endExclusive: true }, normalizedSpanSha256: span.excerptHash!.slice(7) };
    };
    const ids = [candidate.factId, candidate.definitionFactId, ...candidate.discovery.contextFactIds];
    const facts = ids.map((id) => event.facts.find((fact) => fact.id === id));
    if (!this.isLive(candidate) || this.#previewCapture || sha(content) !== source.sourceTextSha256 ||
      Buffer.byteLength(content, "utf8") !== source.sourceBytes || !valid(ranges.function) || !valid(ranges.parameter) || !valid(ranges.otherwise) ||
      ranges.branches.length !== candidate.semantics.branches.length || ranges.branches.length < 2 || ranges.branches.length > 6 ||
      facts.some((fact) => !fact || fact.source.kind !== "source_span") ||
      !same(facts[0]!.source, createSourceSpan(context, ranges.function)) ||
      !same(facts[1]!.source, createSourceSpan(context, ranges.function)) ||
      canonicalFiniteDecimal(content.slice(ranges.otherwise.start, ranges.otherwise.end)) !== candidate.semantics.otherwise ||
      ranges.branches.some((range, index) => {
        const branch = candidate.semantics.branches[index]!;
        return !valid(range.condition) || !valid(range.threshold) || !valid(range.returnValue) ||
          range.threshold.start < range.condition.start || range.threshold.end > range.condition.end || range.returnValue.start < range.condition.end ||
          (index > 0 && range.condition.start < ranges.branches[index - 1]!.returnValue.end) || range.returnValue.end > ranges.otherwise.start ||
          canonicalFiniteDecimal(content.slice(range.threshold.start, range.threshold.end)) !== branch.upperExclusive ||
          canonicalFiniteDecimal(content.slice(range.returnValue.start, range.returnValue.end)) !== branch.output ||
          content.slice(range.condition.start, range.condition.end).replace(/\s+/gu, "") !==
            candidate.discovery.parameterIdentifier + "<" + content.slice(range.threshold.start, range.threshold.end);
      })) { this.#previewCitationInvalid = true; return; }
    // Context facts have independently committed, same-parse source spans.
    // Convert coordinates back to offsets, then require an exact round trip.
    const contextCitations: NumericDiscoveryPreviewObservation["relevance"]["context"][number][] = [];
    const offset = (line: number, column: number): number => {
      if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1) return -1;
      let current = 1, start = 0;
      for (let i = 0; i < content.length && current < line; i += 1) if (content[i] === "\n") { current += 1; start = i + 1; }
      const end = content.indexOf("\n", start), value = start + column - 1;
      return current === line && value <= (end < 0 ? content.length : end) ? value : -1;
    };
    for (const fact of facts.slice(2)) {
      if (!fact || fact.source.kind !== "source_span") { this.#previewCitationInvalid = true; return; }
      const span = fact.source, range = { start: offset(span.startLine, span.startColumn), end: offset(span.endLine, span.endColumn) };
      if (range.start < 0 || range.end <= range.start || range.end > content.length || !same(span, createSourceSpan(context, range))) {
        this.#previewCitationInvalid = true; return;
      }
      contextCitations.push({ factId: fact.id, predicate: fact.predicate, citation: citation(range) });
    }
    const observation: NumericDiscoveryPreviewObservation = {
      task: { originalSha256: candidate.originalTaskSha256, normalizedSha256: candidate.normalizedTaskSha256,
        runnerSha256: candidate.runnerTaskSha256, objectiveId: candidate.objectiveId, objectiveProfile: candidate.objectiveProfile },
      requestId: candidate.requestId, investigationId: candidate.investigationId, snapshotId: candidate.snapshotId,
      lineage: { factId: candidate.factId, definitionFactId: candidate.definitionFactId, readOperationId: candidate.readOperationId,
        parseOperationId: candidate.parseOperationId, extractorId: candidate.producer.id, extractorVersion: candidate.producer.version },
      declaration: { identifier: candidate.discovery.functionIdentifier, parameterIdentifier: candidate.discovery.parameterIdentifier, citation: citation(ranges.function) },
      domain: "finite_number", branches: candidate.semantics.branches.map((branch, index) => ({ ordinal: index + 1, comparator: "<",
        threshold: branch.upperExclusive, output: branch.output, condition: citation(ranges.branches[index]!.condition),
        thresholdCitation: citation(ranges.branches[index]!.threshold), outputCitation: citation(ranges.branches[index]!.returnValue) })),
      otherwise: { output: candidate.semantics.otherwise, outputCitation: citation(ranges.otherwise) },
      relevance: { basis: "parsed_declarations_and_committed_same_file_calls", inputRoleTokens: candidate.discovery.inputRoleTokens,
        outputRoleTokens: candidate.discovery.outputRoleTokens, contextIdentifiers: candidate.discovery.contextIdentifiers,
        context: contextCitations, valuesProvidedByTask: false } };
    this.#previewCapture = freeze({ deadline: event.input.deadlineMonotonicMs!, facts: facts.map((fact) => stableSerialize(fact)), observation });
  }
  /** Settlement only adds the actual stop/coverage metadata to a capture made
   * while live. It cannot mint from the returned (cloned) investigation DTO. */
  private preview(investigation: InvestigationRunnerResult): NumericDiscoveryPreview {
    const unavailable = (reason: Extract<NumericDiscoveryPreview, { status: "unavailable" }>["reason"]): NumericDiscoveryPreview =>
      freeze({ profile: "numeric_discovery_preview/1", status: "unavailable", reason, stopReason: investigation.stop.reason, authority: "none" });
    const capture = this.#previewCapture;
    if (this.options.signal?.aborted || this.options.cancellation.isCancellationRequested() ||
      (capture && this.options.clock.monotonicMs() >= capture.deadline)) return unavailable("request_not_completed");
    if (this.#previewCitationInvalid) return unavailable("source_citation_invalid");
    if (!capture || this.#summaries.length !== 1) return unavailable("no_unique_admitted_observation");
    const o = capture.observation, ids = [o.lineage.factId, o.lineage.definitionFactId, ...o.relevance.context.map((fact) => fact.factId)];
    const records = investigation.operationRecords;
    const reads = records.filter((r) => r.operation.id === o.lineage.readOperationId && r.operation.type === "read_file" && r.status === "completed");
    const parses = records.filter((r) => r.operation.id === o.lineage.parseOperationId && r.operation.type === "parse_file" && r.status === "completed");
    if (investigation.investigationId !== o.investigationId || investigation.snapshotId !== o.snapshotId || reads.length !== 1 || parses.length !== 1 ||
      investigation.budgetState.usage.parsedFiles !== 1 || records.indexOf(reads[0]!) >= records.indexOf(parses[0]!) ||
      ids.some((id, index) => {
        const facts = investigation.facts.filter((f) => f.id === id);
        return facts.length !== 1 || stableSerialize(facts[0]) !== capture.facts[index] || !parses[0]!.producedFactIds.some((produced) => produced === id);
      })) return unavailable("settled_lineage_mismatch");
    const numericIds = [o.lineage.factId, o.lineage.definitionFactId];
    const evidence = investigation.evidence.filter((e) => e.factIds.some((id) => numericIds.includes(id))), evidenceIds = evidence.map((e) => e.id);
    if (investigation.safeToProject !== false || investigation.stop.safeToProject !== false ||
      !evidence.some((e) => e.factIds.some((id) => id === o.lineage.factId)) ||
      evidence.some((e) => e.role !== "context_only" || e.claimId !== undefined) ||
      investigation.claims.some((claim) => claim.derivation.inputFactIds.some((id) => numericIds.includes(id)) || claim.supportingEvidenceIds.some((id) => evidenceIds.includes(id))) ||
      investigation.hypotheses.some((h) => h.supportingEvidenceIds.some((id) => evidenceIds.includes(id))) ||
      investigation.claims.some((claim) => claim.type === "implementation_owner" && claim.status === "supported") ||
      investigation.questions.some((q) => q.status === "answered") || investigation.findings.some((f) => f.status === "confirmed")) return unavailable("native_authority_conflict");
    return freeze({ profile: "numeric_discovery_preview/1", status: "available", observation: o,
      inspection: { admittedFiles: 1, fullyParsedFiles: 1, scope: "one_admitted_source_file", uniqueness: "supported_matches_in_this_file_only",
        wholeRepositoryCoverage: "not_established", otherImplementations: "not_excluded", unsupportedSourceForms: "not_excluded" },
      stopReason: investigation.stop.reason, authority: "none", acceptance: "unaccepted_local_candidate", owner: "not_established",
      nativeTaskAnswer: "not_established", safeToProject: false, lifecycle: "settled_display_data_only" });
  }
  isLive(value: unknown): boolean {
    return !this.#closed && !this.options.signal?.aborted && !this.options.cancellation.isCancellationRequested() &&
      this.#input?.deadlineMonotonicMs !== undefined && this.options.clock.monotonicMs() < this.#input.deadlineMonotonicMs &&
      this.#custodian.state(this.#grant.session, this.#grant.custody) === "active" &&
      !!value && typeof value === "object" && this.#live.has(value);
  }
  private projectNavigation(state: Readonly<DeterministicPlannerState>): readonly NumericNavigationProjection[] {
    this.active();
    const input = this.#input;
    // Authenticate original owned references, not a cloned post-run state/DTO.
    if (!input?.request || state.snapshot !== input.snapshot || state.taskUnderstanding !== input.request.task || state.repositoryChanged ||
      state.snapshotId !== input.snapshot.id || state.operationRecords.length > 20) return [];
    const leads: NumericNavigationProjection[] = [], targets = new Set<string>();
    for (const candidate of this.#summaries) {
      if (!this.isLive(candidate) || candidate.requestId !== input.request.requestId || candidate.investigationId !== input.investigationId ||
        candidate.objectiveId !== this.objective.id || candidate.snapshotId !== input.snapshot.id) continue;
      const capture = this.#captures.get(candidate.source.fileId), relationships = this.#relationships.get(candidate.source.fileId);
      if (!capture || !relationships || sha(capture.input.content) !== candidate.source.sourceTextSha256) continue;
      const parse = state.operationRecords.find((r) => this.#ownedRecords.has(r) && r.operation.id === candidate.parseOperationId && r.status === "completed");
      const read = state.operationRecords.find((r) => this.#ownedRecords.has(r) && r.operation.id === candidate.readOperationId && r.status === "completed");
      if (!parse || !read || !exactIds(parse.operation.questionIds, candidate.questionIds) || !exactIds(parse.operation.hypothesisIds, candidate.hypothesisIds)) continue;
      const stillCommitted = (id: string): boolean => {
        const facts = state.facts.filter((f) => f.id === id && f.status === "active");
        const original = capture.result.facts.find((f) => f.id === id);
        if (facts.length !== 1 || !original || !parse.producedFactIds.some((produced) => produced === id)) return false;
        const { operationId, ...provenance } = facts[0]!.provenance;
        return operationId === parse.operation.id && same({ ...facts[0]!, provenance }, original);
      };
      if (![candidate.factId, candidate.definitionFactId].every(stillCommitted)) continue;
      for (const original of relationships.facts) {
        if (original.kind !== "relation" || original.predicate !== "imports" || original.subject.fileId !== candidate.source.fileId) continue;
        const specifier = original.object.attributes?.moduleSpecifier;
        if (typeof specifier !== "string") continue;
        const fact = state.facts.find((f) => f.id === original.id && f.status === "active" && f.provenance.operationId === parse.operation.id);
        if (!fact || !parse.producedFactIds.some((id) => id === fact.id)) continue;
        const { operationId: _operationId, ...provenance } = fact.provenance;
        if (!same({ ...fact, provenance }, original)) continue;
        const target = resolveExplicitRelativeImport(candidate.source.path, specifier, input.snapshot.files);
        if (!target || target.snapshotId !== input.snapshot.id || target.id === candidate.source.fileId || targets.has(target.normalizedPath) ||
          !target.readable || target.generated || target.secretRisk !== "none" || isSecretLikePath(target.normalizedPath)) continue;
        const previous = this.#navigationTargets.get(target.id);
        if (previous && (previous.candidate !== candidate || previous.relationshipFactId !== fact.id || previous.fingerprint !== target.contentFingerprint)) continue;
        const targetRecords = state.operationRecords.filter((r) =>
          (r.operation.type === "read_file" || r.operation.type === "parse_file") && r.operation.path === target.normalizedPath);
        let continuation: NonNullable<NumericNavigationProjection["continuation"]>;
        if (targetRecords.length === 0) {
          // Deferred numeric operations are NOT retained as ordinary seeds by
          // the Planner. An already queued ordinary target is not relabeled.
          if (state.operationCandidates.some((op) => (op.type === "read_file" || op.type === "parse_file") && op.path === target.normalizedPath)) continue;
          if (!previous && this.#navigationTargets.size >= 16) continue;
          this.#navigationTargets.set(target.id, { candidate, relationshipFactId: fact.id, fingerprint: target.contentFingerprint });
          continuation = { type: "read_file" };
        } else {
          const predecessor = targetRecords[0]!;
          if (!previous || targetRecords.length !== 1 || predecessor.operation.type !== "read_file" || predecessor.status !== "completed" ||
            !this.#navigationReads.has(predecessor) || !this.#ownedRecords.has(predecessor) ||
            state.operationRecords.indexOf(predecessor) <= state.operationRecords.indexOf(parse) ||
            predecessor.actualCost?.fileReads !== 1 || predecessor.actualCost.fileBytes !== target.sizeBytes ||
            !exactIds(predecessor.operation.questionIds, parse.operation.questionIds) || !exactIds(predecessor.operation.hypothesisIds, parse.operation.hypothesisIds)) continue;
          continuation = { type: "parse_file", readOperationId: predecessor.operation.id };
        }
        targets.add(target.normalizedPath);
        leads.push(freeze({ profile: candidate.profile === "request_owned_numeric_decision_navigation/1"
          ? "request_owned_numeric_decision_navigation_projection/1" : "request_owned_numeric_navigation_projection/1", requestId: input.request.requestId,
          investigationId: input.investigationId, snapshotId: input.snapshot.id, objectiveId: candidate.objectiveId,
          originalTaskSha256: candidate.originalTaskSha256, normalizedTaskSha256: candidate.normalizedTaskSha256,
          source: candidate.source, numericFactId: candidate.factId, definitionFactId: candidate.definitionFactId,
          readOperationId: candidate.readOperationId, parseOperationId: candidate.parseOperationId,
          relationshipFactId: fact.id, moduleSpecifier: specifier, targetFileId: target.id, targetPath: target.normalizedPath,
          targetFingerprint: target.contentFingerprint, continuation, parserRuntimeSha256: candidate.parser.runtimeSha256,
          questionIds: [...parse.operation.questionIds], hypothesisIds: [...parse.operation.hypothesisIds],
          acceptance: "unaccepted_local_candidate", authority: "none" }));
        this.#projections += 1;
        if (leads.length === 16) return Object.freeze(leads);
      }
    }
    return Object.freeze(leads);
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true; this.#live.clear(); this.#captures.clear(); this.#relationships.clear(); this.#contributors.length = 0;
    this.#navigationTargets.clear(); this.#navigationReads.clear();
    this.#ownedRecords.clear(); this.#input = undefined; this.#seed = undefined;
    this.#custodian.revoke(this.#grant.session, this.#grant.custody);
  }
  discardPreview(): void { this.#previewCapture = undefined; }
  report(investigation: InvestigationRunnerResult): OwnedNumericWitnessRun | OwnedNumericDecisionRun | OwnedNumericDiscoveryRun | OwnedNumericDiscoveryPreviewRun {
    if (!this.#closed || this.#custodian.state(this.#grant.session, this.#grant.custody) !== "revoked") fail("numeric_admission_cleanup");
    const shared = { investigation, refusals: Object.freeze([...this.#refusals]), parserCalls: this.#calls, closed: true as const, parserRevoked: true as const,
      ...(this.continuation ? { navigation: Object.freeze({ astParses: this.#astParses, relationshipFacts: this.#relationshipFacts, projections: this.#projections }) } : {}) };
    if (this.objective.profile === NUMERIC_DECISION_DISCOVERY_PROFILE) {
      const candidates = this.#summaries.filter((candidate): candidate is OwnedNumericDiscoveryCandidate =>
        "discovery" in candidate && "objectiveProfile" in candidate && candidate.objectiveProfile === NUMERIC_DECISION_DISCOVERY_PROFILE);
      if (candidates.length !== this.#summaries.length) fail("numeric_admission_profile_mismatch");
      const preview = this.previewEnabled ? this.preview(investigation) : undefined;
      this.#previewCapture = undefined;
      return Object.freeze({ ...shared, candidates: Object.freeze(candidates), ...(preview ? { preview } : {}) });
    }
    if (this.objective.profile === NUMERIC_DECISION_OBJECTIVE_PROFILE) {
      const candidates = this.#summaries.filter((candidate): candidate is OwnedNumericDecisionCandidate => candidate.profile === "request_owned_numeric_decision_navigation/1");
      if (candidates.length !== this.#summaries.length) fail("numeric_admission_profile_mismatch");
      return Object.freeze({ ...shared, candidates: Object.freeze(candidates) });
    }
    const candidates = this.#summaries.filter((candidate): candidate is OwnedNumericNavigationCandidate => candidate.profile === "request_owned_numeric_navigation/1");
    if (candidates.length !== this.#summaries.length) fail("numeric_admission_profile_mismatch");
    return Object.freeze({ ...shared, candidates: Object.freeze(candidates) });
  }
}

/** Explicit, production-callable deterministic assembly. No default assembly
 * imports this module. No caller runtime/custodian/extractor/attestation/planner
 * is accepted. Ports retain their existing trusted local execution boundary.
 * One assembly instance owns one run; summaries never authorize reuse or edits.
 */
export function createOwnedNumericWitnessRunner(options: OwnedNumericWitnessRunnerOptions) {
  return createOwnedRunner(options, false);
}

/** Explicit additional source-relationship inspection and active native planning.
 * The ordinary witness-only route and default live assembly remain unchanged. */
export function createOwnedNumericContinuationRunner(options: OwnedNumericWitnessRunnerOptions) {
  return createOwnedRunner(options, true);
}

/** Separate versioned semantic opt-in; no default or Boolean profile change. */
export function createOwnedNumericDecisionContinuationRunner(options: OwnedNumericWitnessRunnerOptions): DecisionRunner {
  return createOwnedRunner(options, true, true);
}
/** Unknown-value discovery is a separate explicit opt-in, never exact fallback. */
export function createOwnedNumericDecisionDiscoveryRunner(options: OwnedNumericWitnessRunnerOptions): DiscoveryRunner {
  return createOwnedRunner(options, true, true, true);
}

/** Separate opt-in capture, not report/candidate conversion. */
export function createOwnedNumericDiscoveryPreviewCaptureRunner(options: OwnedNumericWitnessRunnerOptions): DiscoveryPreviewRunner {
  return createOwnedRunner(options, true, true, true, true);
}

function createOwnedRunner(options: OwnedNumericWitnessRunnerOptions, continuation: boolean): BooleanRunner;
function createOwnedRunner(options: OwnedNumericWitnessRunnerOptions, continuation: true, decision: true): DecisionRunner;
function createOwnedRunner(options: OwnedNumericWitnessRunnerOptions, continuation: true, decision: true, discovery: true): DiscoveryRunner;
function createOwnedRunner(options: OwnedNumericWitnessRunnerOptions, continuation: true, decision: true, discovery: true, preview: true): DiscoveryPreviewRunner;
function createOwnedRunner(options: OwnedNumericWitnessRunnerOptions, continuation: boolean, decision = false, discovery = false, preview = false):
  OwnedRunnerControl & { run(input: InvestigationRunnerInput, originalTask: string): Promise<OwnedNumericWitnessRun | OwnedNumericDecisionRun | OwnedNumericDiscoveryRun | OwnedNumericDiscoveryPreviewRun> } {
  if (!options || typeof options !== "object" || isProxy(options) || Object.getPrototypeOf(options) !== Object.prototype ||
    Reflect.ownKeys(options).some((key) => typeof key !== "string" ||
      !["clock", "cancellation", "repositoryReader", "repositorySearch", "signal"].includes(key) ||
      !("value" in Object.getOwnPropertyDescriptor(options, key)!))) fail("numeric_admission_options");
  const captured = Object.freeze({ ...options });
  let used = false, revoked = false;
  let scope: RequestScope | undefined;
  return Object.freeze({
    async run(input: InvestigationRunnerInput, originalTask: string): Promise<OwnedNumericWitnessRun | OwnedNumericDecisionRun | OwnedNumericDiscoveryRun | OwnedNumericDiscoveryPreviewRun> {
      if (used || revoked) fail("numeric_admission_closed");
      used = true;
      const parsed = discovery ? parseNumericDecisionDiscoveryObjective(originalTask) : decision ? parseNumericDecisionObjective(originalTask) : parseTaskBehaviorObjective(originalTask);
      if (parsed.status !== "accepted") fail("numeric_admission_objective");
      scope = new RequestScope(captured, parsed.objective, continuation, preview);
      try {
        const runner = createInvestigationRunner({ clock: captured.clock, cancellation: captured.cancellation,
          repositoryReader: captured.repositoryReader, repositorySearch: captured.repositorySearch,
          factExtractor: createFactExtractorRegistry([scope.extractor]), graphStore: createInMemoryKnowledgeGraphStore(),
          plannerSignal: captured.signal, ownedAdmission: scope.hooks });
        const result = await runner.run(input);
        return scope.report(result);
      } catch (error) { scope.discardPreview(); throw error; }
      finally { scope.close(); }
    },
    revoke() { revoked = true; scope?.discardPreview(); scope?.close(); },
    isLiveCandidate(value: unknown): boolean { return scope?.isLive(value) ?? false; },
  });
}
