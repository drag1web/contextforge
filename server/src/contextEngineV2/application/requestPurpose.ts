import { createHash, randomUUID } from "node:crypto";
import type { FactRecord, FileDescriptor, InvestigationOperation, InvestigationOperationRecord } from "../contracts/index.js";
import type { RepositoryReadSuccess, SearchResult } from "../ports/index.js";
import type { InvestigationRunnerInput, InvestigationRunnerResult, DeterministicInvestigationSeed } from "./investigationRunnerTypes.js";
import { InvestigationRunnerError } from "./investigationRunnerTypes.js";
import { createDeterministicInvestigationInterpreter } from "./deterministicInvestigationInterpreter.js";
import { createDeterministicOperation, operationTargetKey, validateOperation } from "./operationIdentity.js";
import { ZERO_OPERATION_COST } from "./operationCost.js";
import { moduleSpecifierFromFact, resolveExplicitRelativeImport } from "./deterministicInvestigationPlanner.js";
import { cloneDomainValue, sortedUnique, stableSerialize } from "../domain/investigationDomainSupport.js";
import { pathMatchesNegativeConstraints } from "../domain/negativeConstraintMatcher.js";
import { isSecretLikePath } from "../../selection/safetyPolicy.js";
import { selectDeterministicSearchCues } from "./deterministicTaskTerms.js";

/** Internal trusted Runner seam. Neither a DTO nor an inspection receipt is authority. */
export class RequestPurposeError extends InvestigationRunnerError {
  constructor(readonly reason: string) {
    super("invalid_input", `Request purpose boundary rejected: ${reason}.`);
    this.name = "RequestPurposeError";
  }
}
interface SourceBinding {
  snapshotId: string; fileId: string; path: string; descriptorFingerprint: string;
  sourceSha256?: string; sourceBytes?: number;
}
interface Grant {
  operation: InvestigationOperation;
  parentReceiptId: string | null;
  source?: SourceBinding;
  continuation?: ImportContributor;
}
interface ImportContributor {
  id: string; producer: Execution; fact: FactRecord; factDigest: string;
  source: SourceBinding; target: SourceBinding; operation: InvestigationOperation;
  searchOperation: InvestigationOperation;
}
interface Execution {
  operation: InvestigationOperation; receiptId: string; parents: string[];
  phase: "active" | "completed" | "failed";
  source?: SourceBinding; read?: SourceBinding;
  selections: Map<string, SourceBinding>;
  selectionStaged: boolean; parseVerified: boolean;
  factsStaged: boolean; continuations: ImportContributor[];
}
export interface RequestPurposeAudit {
  profile: "request_owned_investigation_purpose/1";
  invocationId: string; requestId: string; investigationId: string;
  snapshotId: string; taskSha256: string; state: string;
  retainedTickets: number; retainedSources: number; retainedContributors: number;
  events: readonly Record<string, unknown>[];
}
const audits = new WeakMap<object, RequestPurposeAudit>();
const digest = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const same = (a: unknown, b: unknown): boolean => stableSerialize(a) === stableSerialize(b);
const purpose = (op: InvestigationOperation): object => ({ questionIds: op.questionIds, hypothesisIds: op.hypothesisIds });
const search = (op: InvestigationOperation): boolean => ["search_text", "search_paths", "search_symbols"].includes(op.type);
function publicSource(source: SourceBinding): object {
  return { snapshotId: source.snapshotId, fileId: source.fileId, descriptorFingerprint: source.descriptorFingerprint,
    ...(source.sourceSha256 === undefined ? {} : { sourceSha256: source.sourceSha256, sourceBytes: source.sourceBytes }) };
}

/** Historical, copied diagnostics only. No live scope, ticket or source text escapes. */
export function inspectRequestPurpose(result: InvestigationRunnerResult | Error): RequestPurposeAudit | undefined {
  const audit = audits.get(result);
  return audit && cloneDomainValue(audit);
}

/** A fresh scope interprets its own request; it accepts no caller-supplied seed.
 * Methods are for the trusted Runner's validated selection/commit seams, not an
 * external admission API. Same-realm engine code and repository ports are trusted.
 * Opaque tickets are authenticated by this scope's private WeakMap, never IDs.
 */
export function createRequestPurposeInvestigation(input: InvestigationRunnerInput, lifetime: {
  cancelled(): boolean; now(): number;
}): { seed: DeterministicInvestigationSeed; scope: RequestPurposeScope } {
  if (!input.request) throw new RequestPurposeError("request_required");
  if (lifetime.cancelled()) throw new RequestPurposeError("request_cancelled");
  if (!same(input.request.snapshot, input.snapshot) || input.request.purpose !== input.purpose) throw new RequestPurposeError("request_binding_mismatch");
  const seed = createDeterministicInvestigationInterpreter().interpret(input.request);
  return { seed, scope: new RequestPurposeScope(input, seed, lifetime) };
}

export type { RequestPurposeScope };
class RequestPurposeScope {
  readonly #invocationId = randomUUID();
  readonly #requestId: string;
  readonly #investigationId: string;
  readonly #snapshotId: string;
  readonly #taskSha256: string;
  readonly #files = new Map<string, FileDescriptor>();
  readonly #grants = new Map<string, Grant[]>();
  readonly #completed = new Set<string>();
  readonly #running = new Set<string>();
  readonly #edges = new Set<string>();
  readonly #events: Record<string, unknown>[] = [];
  #tickets = new WeakMap<object, Execution>();
  #contributors = new WeakMap<object, ImportContributor>();
  #contributorCount = 0;
  #ticketCount = 0;
  #state = "active";
  readonly #negative: NonNullable<InvestigationRunnerInput["request"]>["negativeConstraints"];
  readonly #deadline: number | undefined;
  constructor(input: InvestigationRunnerInput, seed: DeterministicInvestigationSeed, readonly lifetime: { cancelled(): boolean; now(): number }) {
    const request = input.request!;
    this.#requestId = request.requestId;
    this.#investigationId = input.investigationId;
    this.#snapshotId = input.snapshot.id;
    this.#taskSha256 = digest(request.task.normalizedTask);
    this.#negative = cloneDomainValue(request.negativeConstraints);
    this.#deadline = input.deadlineMonotonicMs;
    this.active();
    this.event("scope_opened");
    input.snapshot.files.forEach(file => this.#files.set(file.normalizedPath, cloneDomainValue(file)));
    const questions = new Set(seed.questions.map(q => q.id));
    const hypotheses = new Set(seed.hypotheses.map(h => h.id));
    for (const candidate of input.operationCandidates) {
      if (candidate.questionIds.some(id => !questions.has(id)) || candidate.hypothesisIds.some(id => !hypotheses.has(id))) this.fail("unknown_purpose");
      if (candidate.questionIds.length || candidate.hypothesisIds.length) this.fail("caller_purpose_not_issued");
    }
    const firstCue = selectDeterministicSearchCues(request.task.normalizedTask)[0];
    for (const raw of seed.operationCandidates) {
      const operation = cloneDomainValue(raw);
      // These are the existing Planner's explicit-target and first-term gap
      // paths, grounded in the actual interpreter's own seed/gap records.
      if (operation.type === "read_file" || operation.type === "search_symbols") {
        operation.questionIds = sortedUnique(seed.questions.map(q => q.id));
        operation.hypothesisIds = sortedUnique(seed.hypotheses.map(h => h.id));
      } else if (operation.type === "search_text" && firstCue?.type === operation.type && operation.query === firstCue.query) {
        operation.questionIds = sortedUnique([...operation.questionIds, ...seed.knowledgeGaps.flatMap(g =>
          g.suggestedOperations.filter(p => ["search_text", "search_paths", "search_symbols"].includes(p.type)).flatMap(p => p.questionIds))]);
        operation.hypothesisIds = sortedUnique([...operation.hypothesisIds, ...seed.knowledgeGaps.filter(g =>
          g.suggestedOperations.some(p => ["search_text", "search_paths", "search_symbols"].includes(p.type))).flatMap(g => g.relatedHypothesisIds)]);
      }
      this.#grants.set(operation.id, [{ operation, parentReceiptId: null }]);
      this.event("interpretation_root", { operationId: operation.id, operationType: operation.type, ...purpose(operation) });
    }
  }
  private event(type: string, data: Record<string, unknown> = {}): void {
    if (this.#events.length < 2048) this.#events.push({ sequence: this.#events.length, type, ...data });
  }
  private fail(reason: string): never {
    this.event("purpose_rejected", { reason });
    throw new RequestPurposeError(reason);
  }
  private active(): void {
    if (this.#state !== "active") this.fail(`request_${this.#state}`);
    if (this.lifetime.cancelled()) { this.close("cancelled"); this.fail("request_cancelled"); }
    if (this.#deadline !== undefined && this.lifetime.now() >= this.#deadline) { this.close("expired"); this.fail("request_expired"); }
  }
  private descriptor(path: string): SourceBinding {
    const file = this.#files.get(path);
    if (!file || file.snapshotId !== this.#snapshotId || file.path !== path || !file.readable || file.generated ||
      file.secretRisk !== "none" || isSecretLikePath(path) || pathMatchesNegativeConstraints(path, this.#negative) ||
      this.#negative.some(n => n.kind === "semantic")) this.fail("unauthorized_source_selection");
    return { snapshotId: this.#snapshotId, fileId: file.id, path, descriptorFingerprint: file.contentFingerprint };
  }
  private matches(operation: InvestigationOperation): Grant[] {
    const candidates = this.#grants.get(operation.id);
    if (!candidates?.length) return [];
    const targetKey = operationTargetKey(operation);
    let grants = candidates.filter(g => g.operation.type === operation.type && operationTargetKey(g.operation) === targetKey);
    const questions = new Set(grants.flatMap(g => g.operation.questionIds));
    const hypotheses = new Set(grants.flatMap(g => g.operation.hypothesisIds));
    if (!operation.questionIds.length || !operation.hypothesisIds.length || operation.questionIds.some(id => !questions.has(id)) ||
      operation.hypothesisIds.some(id => !hypotheses.has(id))) return [];
    if (grants.some(g => g.continuation)) {
      // Do not union one contributor's purpose into another target's grant.
      const requestedPurpose = purpose(operation);
      const matchingContinuations: Grant[] = [];
      for (const grant of grants) {
        const continuation = grant.continuation;
        if (!continuation) continue;
        if (continuation.producer.phase !== "completed" ||
          digest(stableSerialize(continuation.fact)) !== continuation.factDigest) return [];
        if (same(purpose(grant.operation), requestedPurpose)) matchingContinuations.push(grant);
      }
      grants = matchingContinuations;
      if (search(operation)) {
        if (new Set(grants.map(g => g.continuation!.target.fileId)).size !== 1) return [];
      } else if (operation.type === "follow_relationship") {
        if (operation.maxHops !== 1 || operation.predicates.length !== 1 || grants.some(g =>
          g.continuation!.fact.kind !== "relation" || g.continuation!.fact.subject.id !== operation.fromEntityId ||
          g.continuation!.fact.predicate !== operation.predicates[0])) return [];
      } else return [];
    }
    return grants;
  }
  canPlan(operation: InvestigationOperation): boolean {
    this.active();
    validateOperation(operation, this.#snapshotId as InvestigationRunnerInput["snapshot"]["id"]);
    return !this.#completed.has(operation.id) && !this.#running.has(operation.id) && this.matches(operation).length > 0;
  }
  start(operation: InvestigationOperation): object {
    this.active();
    validateOperation(operation, this.#snapshotId as InvestigationRunnerInput["snapshot"]["id"]);
    if (this.#completed.has(operation.id) || this.#running.has(operation.id)) this.fail("purpose_replayed");
    const grants = this.matches(operation);
    if (!grants.length) this.fail("missing_causal_issuance");
    let source: SourceBinding | undefined;
    if (operation.type === "read_file" || operation.type === "parse_file") {
      const descriptor = this.descriptor(operation.path);
      source = grants.find(g => g.source)?.source ?? descriptor;
      if (!same(descriptor, { snapshotId: source.snapshotId, fileId: source.fileId, path: source.path, descriptorFingerprint: source.descriptorFingerprint })) this.fail("source_binding_mismatch");
      if (operation.type === "parse_file" && (!source.sourceSha256 || !grants.every(g => g.parentReceiptId !== null))) this.fail("missing_read_ancestry");
    } else if (operation.type === "follow_relationship") {
      source = grants[0]?.source;
      if (!source?.sourceSha256 || !grants.every(g => g.continuation && g.parentReceiptId &&
        same(g.source, source) && same(this.descriptor(g.continuation.target.path), {
          snapshotId: g.continuation.target.snapshotId, fileId: g.continuation.target.fileId,
          path: g.continuation.target.path, descriptorFingerprint: g.continuation.target.descriptorFingerprint }))) this.fail("relationship_source_mismatch");
    }
    const ticket = Object.freeze(Object.create(null)) as object;
    const execution: Execution = { operation: cloneDomainValue(operation), receiptId: randomUUID(),
      parents: sortedUnique(grants.flatMap(g => g.parentReceiptId ? [g.parentReceiptId] : [])), phase: "active", selections: new Map(), selectionStaged: false, parseVerified: false,
      factsStaged: false, continuations: grants.flatMap(g => g.continuation ? [g.continuation] : []), ...(source ? { source: { ...source } } : {}) };
    this.#tickets.set(ticket, execution); this.#ticketCount++; this.#running.add(operation.id);
    this.event("purpose_issued", { receiptId: execution.receiptId, operationId: operation.id, operationType: operation.type,
      parentReceiptIds: execution.parents, ...purpose(operation), ...(source ? { source: publicSource(source) } : {}) });
    if (execution.continuations.length) this.event("continuation_issued", { receiptId: execution.receiptId, operationId: operation.id,
      contributors: execution.continuations.map(c => ({ contributorId: c.id, factId: c.fact.id, producerOperationId: c.producer.operation.id,
        producerReceiptId: c.producer.receiptId, source: publicSource(c.source), target: publicSource(c.target) })) });
    this.event("purpose_used", { receiptId: execution.receiptId, operationId: operation.id });
    return ticket;
  }
  private execution(ticket: object): Execution {
    this.active();
    const execution = ticket && typeof ticket === "object" ? this.#tickets.get(ticket) : undefined;
    if (!execution) this.fail("unissued_or_foreign_purpose");
    if (execution.phase !== "active") this.fail("purpose_replayed");
    return execution;
  }
  exactPathForSearch(ticket: object): string | undefined {
    const execution = this.execution(ticket);
    if (execution.operation.type !== "search_paths") this.fail("search_ancestry_mismatch");
    // Search admission has already required one exact target across all contributors.
    return execution.continuations[0]?.target.path;
  }

  stageSearchSelection(ticket: object, leads: readonly SearchResult[]): void {
    const execution = this.execution(ticket);
    if (!search(execution.operation) || execution.selectionStaged) this.fail("search_ancestry_mismatch");
    execution.selectionStaged = true;
    for (const lead of leads) {
      if (lead.snapshotId !== this.#snapshotId || lead.kind !== "lead") this.fail("source_binding_mismatch");
      const source = this.descriptor(lead.path);
      if (execution.continuations.length && !execution.continuations.some(c => same(c.target, source))) this.fail("continuation_target_substitution");
      execution.selections.set(source.path, source);
      this.event("source_selected", { receiptId: execution.receiptId, operationId: execution.operation.id, source: publicSource(source) });
    }
  }
  stageRead(ticket: object, read: RepositoryReadSuccess): void {
    const execution = this.execution(ticket), source = execution.source;
    if (execution.operation.type !== "read_file" || !source || execution.read || read.snapshotId !== source.snapshotId ||
      read.fileId !== source.fileId || read.path !== source.path || read.contentFingerprint !== source.descriptorFingerprint ||
      read.bytesRead !== this.#files.get(source.path)?.sizeBytes || Buffer.byteLength(read.content, "utf8") !== read.bytesRead || read.startLine !== 1) this.fail("read_source_mismatch");
    execution.read = { ...source, sourceSha256: digest(read.content), sourceBytes: read.bytesRead };
    this.event("read_verified", { receiptId: execution.receiptId, operationId: execution.operation.id, source: publicSource(execution.read) });
  }
  validateParse(ticket: object, read: RepositoryReadSuccess | undefined): void {
    const execution = this.execution(ticket), source = execution.source;
    if (execution.operation.type !== "parse_file" || execution.parseVerified || !source?.sourceSha256 || !read || read.snapshotId !== source.snapshotId ||
      read.fileId !== source.fileId || read.path !== source.path || read.contentFingerprint !== source.descriptorFingerprint ||
      read.bytesRead !== source.sourceBytes || digest(read.content) !== source.sourceSha256) this.fail("parse_read_ancestry_mismatch");
    execution.parseVerified = true;
    this.event("parse_verified", { receiptId: execution.receiptId, operationId: execution.operation.id, source: publicSource(source) });
  }
  /** Trusted post-extraction seam. Returned handles stay in the private Runner
   * outcome until its actual atomic commit; a detached fact cannot redeem one. */
  stageParsedFacts(ticket: object, facts: readonly FactRecord[]): readonly object[] {
    const execution = this.execution(ticket), source = execution.source;
    if (execution.operation.type !== "parse_file" || !execution.parseVerified || !source?.sourceSha256 || execution.factsStaged) this.fail("unverified_contributor_producer");
    execution.factsStaged = true;
    const handles: object[] = [], seen = new Set<string>();
    const groups = new Map<string, Array<{ fact: FactRecord; target?: FileDescriptor; query: string | null }>>();
    for (const fact of facts) {
      if (fact.kind !== "relation" || !["imports", "re_exports"].includes(fact.predicate) || fact.status !== "active") continue;
      if (fact.snapshotId !== this.#snapshotId || fact.provenance.operationId !== execution.operation.id ||
        !["parser", "compiler_api"].includes(fact.provenance.method) ||
        fact.source.kind !== "source_span" || fact.source.snapshotId !== source.snapshotId || fact.source.fileId !== source.fileId ||
        fact.source.path !== source.path || fact.source.contentFingerprint !== source.descriptorFingerprint || fact.subject.fileId !== source.fileId ||
        fact.subject.snapshotId !== this.#snapshotId || fact.object.snapshotId !== this.#snapshotId || seen.has(fact.id)) this.fail("contributor_source_mismatch");
      seen.add(fact.id);
      const query = moduleSpecifierFromFact(fact), specifier = fact.object.attributes?.moduleSpecifier;
      const target = typeof specifier === "string" ? resolveExplicitRelativeImport(source.path, specifier, [...this.#files.values()]) : undefined;
      const key = `${fact.subject.id}\0${fact.predicate}`;
      groups.set(key, [...(groups.get(key) ?? []), { fact, target, query }]);
    }
    for (const group of groups.values()) {
      // A one-hop graph operation returns every outgoing edge for this exact
      // subject/predicate. Admit the entire group, or issue no traversal grant.
      if (group.some(({ target, query }) => !query || !target ||
        isSecretLikePath(target.normalizedPath) || pathMatchesNegativeConstraints(target.normalizedPath, this.#negative) ||
        this.#negative.some(n => n.kind === "semantic"))) {
        for (const { fact } of group) this.event("continuation_unavailable", { factId: fact.id, reason: "unresolved_or_excluded_relationship_group" });
        continue;
      }
      for (const { fact, target, query } of group) {
        const targetBinding = this.descriptor(target!.normalizedPath);
        const operation = createDeterministicOperation(this.#snapshotId as InvestigationRunnerInput["snapshot"]["id"], {
          type: "follow_relationship", fromEntityId: fact.subject.id, predicates: [fact.predicate], maxHops: 1,
          reason: "Follow an exact active relationship already present in the graph.",
          questionIds: [...execution.operation.questionIds], hypothesisIds: [...execution.operation.hypothesisIds], priority: 55,
          estimatedCost: { ...ZERO_OPERATION_COST, operations: 1, relationshipHops: 1 }, safetyClassification: "safe",
        });
        const searchOperation = createDeterministicOperation(this.#snapshotId as InvestigationRunnerInput["snapshot"]["id"], {
          type: "search_paths", query: query!, reason: "Resolve an exact module specifier observed in an active relationship fact.",
          questionIds: [...execution.operation.questionIds], hypothesisIds: [...execution.operation.hypothesisIds], priority: 65,
          estimatedCost: { ...ZERO_OPERATION_COST, operations: 1 }, safetyClassification: "safe",
        });
        const contributor: ImportContributor = { id: randomUUID(), producer: execution, fact, factDigest: digest(stableSerialize(fact)),
          source: { ...source }, target: targetBinding, operation, searchOperation };
        const handle = Object.freeze(Object.create(null)) as object;
        this.#contributors.set(handle, contributor); this.#contributorCount++; handles.push(handle);
        this.event("contributor_staged", { contributorId: contributor.id, factId: fact.id, producerOperationId: execution.operation.id,
          producerReceiptId: execution.receiptId, operationId: operation.id, source: publicSource(source), target: publicSource(targetBinding) });
      }
    }
    return Object.freeze(handles);
  }
  finish(ticket: object, record: InvestigationOperationRecord, candidates: readonly InvestigationOperation[], facts: readonly FactRecord[], contributorHandles: readonly object[] = []): void {
    const execution = this.execution(ticket), operation = execution.operation;
    if (record.operation.id !== operation.id || record.operation.type !== operation.type ||
      operationTargetKey(record.operation) !== operationTargetKey(operation) || !same(purpose(record.operation), purpose(operation))) this.fail("operation_ancestry_mismatch");
    const children: Grant[] = [];
    const contributors = contributorHandles.map(handle => {
      const contributor = handle && typeof handle === "object" ? this.#contributors.get(handle) : undefined;
      if (!contributor || contributor.producer !== execution) this.fail("unissued_or_foreign_contributor");
      return contributor;
    });
    if (new Set(contributorHandles).size !== contributorHandles.length) this.fail("contributor_replayed");
    if (record.status === "completed") {
      if (search(operation) && !execution.selectionStaged) this.fail("missing_search_selection");
      if (operation.type === "read_file" && !execution.read) this.fail("missing_verified_read");
      if (operation.type === "parse_file" && !execution.parseVerified) this.fail("missing_verified_parse");
      for (const child of candidates) {
        validateOperation(child, this.#snapshotId as InvestigationRunnerInput["snapshot"]["id"]);
        if (!same(purpose(child), purpose(operation))) this.fail("purpose_substitution");
        let source: SourceBinding | undefined;
        if (search(operation) && child.type === "read_file") source = execution.selections.get(child.path);
        else if (operation.type === "read_file" && child.type === "parse_file" && child.path === operation.path) source = execution.read;
        if (!source) this.fail("source_or_ancestry_substitution");
        children.push({ operation: cloneDomainValue(child), parentReceiptId: execution.receiptId, source: { ...source } });
      }
      const source = execution.source;
      if (operation.type === "parse_file" && (!source || facts.some(f => f.source.kind !== "source_span" || f.source.snapshotId !== source.snapshotId ||
        f.source.fileId !== source.fileId || f.source.contentFingerprint !== source.descriptorFingerprint))) this.fail("fact_source_mismatch");
      for (const contributor of contributors) {
        if (operation.type !== "parse_file" || !facts.includes(contributor.fact) || !record.producedFactIds.includes(contributor.fact.id) ||
          contributor.fact.provenance.operationId !== operation.id || digest(stableSerialize(contributor.fact)) !== contributor.factDigest) this.fail("contributor_not_committed");
        children.push({ operation: contributor.operation, parentReceiptId: execution.receiptId, source: contributor.source, continuation: contributor });
        this.event("contributor_committed", { contributorId: contributor.id, factId: contributor.fact.id, producerOperationId: operation.id,
          producerReceiptId: execution.receiptId, operationId: contributor.operation.id, source: publicSource(contributor.source), target: publicSource(contributor.target) });
      }
      if (operation.type === "follow_relationship") {
        if (!execution.continuations.length) this.fail("missing_relationship_contributor");
        for (const contributor of execution.continuations) {
          if (contributor.producer.phase !== "completed" || digest(stableSerialize(contributor.fact)) !== contributor.factDigest) this.fail("relationship_contributor_changed");
          children.push({ operation: contributor.searchOperation, parentReceiptId: execution.receiptId,
            source: contributor.source, continuation: contributor });
        }
      }
    }
    contributorHandles.forEach(handle => this.#contributors.delete(handle));
    execution.phase = record.status === "completed" ? "completed" : "failed";
    this.#running.delete(operation.id);
    if (record.status === "completed") this.#completed.add(operation.id);
    for (const child of children) {
      const edge = `${execution.receiptId}\0${child.operation.id}${child.continuation ? `\0${child.continuation.id}` : ""}`;
      if (this.#edges.has(edge)) this.fail("delegation_replayed");
      this.#edges.add(edge);
      if (!this.#completed.has(child.operation.id)) this.#grants.set(child.operation.id, [...(this.#grants.get(child.operation.id) ?? []), child]);
      this.event("purpose_delegated", { parentReceiptId: execution.receiptId, parentOperationId: operation.id,
        operationId: child.operation.id, operationType: child.operation.type, source: publicSource(child.source!),
        ...(child.continuation ? { contributorId: child.continuation.id, factId: child.continuation.fact.id, target: publicSource(child.continuation.target) } : {}) });
    }
    this.event("purpose_finished", { receiptId: execution.receiptId, operationId: operation.id, status: record.status, factIds: [...record.producedFactIds] });
  }
  close(reason = "settled"): void {
    if (this.#state !== "active") return;
    this.#state = reason;
    this.#tickets = new WeakMap(); this.#ticketCount = 0;
    this.#contributors = new WeakMap(); this.#contributorCount = 0;
    this.#files.clear(); this.#grants.clear(); this.#running.clear(); this.#completed.clear(); this.#edges.clear();
    this.event("scope_revoked", { reason });
  }
  audit(): RequestPurposeAudit {
    const audit: RequestPurposeAudit = { profile: "request_owned_investigation_purpose/1", invocationId: this.#invocationId,
      requestId: this.#requestId, investigationId: this.#investigationId, snapshotId: this.#snapshotId, taskSha256: this.#taskSha256,
      state: this.#state, retainedTickets: this.#ticketCount, retainedSources: this.#files.size, retainedContributors: this.#contributorCount, events: this.#events };
    return cloneDomainValue(audit);
  }
  settle(result?: InvestigationRunnerResult | Error): void {
    this.close();
    if (result) audits.set(result, this.audit());
  }
}
