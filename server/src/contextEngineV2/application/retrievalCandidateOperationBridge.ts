import { discoverRetrievalCandidates, RETRIEVAL_CANDIDATE_LIMITS } from "./retrievalCandidateDiscovery.js";
import { createDeterministicOperation, validateOperation } from "./operationIdentity.js";
import { estimateCanonicalOperationCost, ZERO_OPERATION_COST } from "./operationCost.js";
import { applyOperationCost, canFitOperationCost, createInvestigationBudgetState } from "../domain/investigationBudget.js";
import { pathMatchesNegativeConstraints } from "../domain/negativeConstraintMatcher.js";
import { isSecretLikePath } from "../../selection/safetyPolicy.js";
import type { ContextEngineShadowCanonicalInput } from "../shadow/shadowTypes.js";
import type { ReadFileOperation } from "../contracts/operations.js";
import type { DiscoverySuggestionReference, RetrievalCandidateDiscovery } from "./retrievalCandidateDiscovery.js";

export const RETRIEVAL_OPERATION_BRIDGE_LIMITS = Object.freeze({ proposals: 4, resultBytes: 131072 });
export interface RetrievalOperationAssociation {
  readonly operationId: string;
  readonly fileId: string;
  readonly normalizedPath: string;
  readonly descriptorFingerprint: string;
  readonly discovery: "direct" | "expanded";
  readonly suggestions: readonly DiscoverySuggestionReference[];
}
export interface RetrievalCandidateOperationBridgeResult {
  readonly schemaVersion: 1;
  readonly algorithmVersion: 1;
  readonly snapshotId: string;
  readonly snapshotRootFingerprint: string;
  readonly basisIdentity: string | null;
  readonly retrievalMetadataIdentity: string | null;
  readonly status: "proposed" | "no_proposals";
  readonly discoveryReason: RetrievalCandidateDiscovery["reason"];
  readonly operations: readonly Readonly<ReadFileOperation>[];
  readonly associations: readonly RetrievalOperationAssociation[];
  readonly accounting: Readonly<{
    directConsidered: number; expandedConsidered: number; admitted: number;
    omittedCap: number; omittedBudget: number; rejectedSafety: number; rejectedIdentity: number;
    discoveryOmitted: number; discoveryRejectedFiles: number; discoveryBlockedRelationshipTargets: number; proposalCap: number;
  }>;
}
export class RetrievalCandidateOperationBridgeError extends Error {
  constructor(readonly code: "discovery_identity_mismatch" | "result_bounds") {
    super(code); this.name = "RetrievalCandidateOperationBridgeError";
  }
}
function invalid(): never { throw new RetrievalCandidateOperationBridgeError("discovery_identity_mismatch"); }
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const PROVENANCE = new Set(["user_literal", "user_clarification", "deterministic_understanding", "model_inferred", "snapshot_structure"]);
const KINDS = new Set(["literal_term", "concept", "role", "action", "proposed_path"]);

/** Inspection proposals, never permission or completed work. Accepts no detached
 * discovery DTO, callback authorizer, budget override, port or execution token. */
export function prepareRetrievalCandidateOperations(canonical: ContextEngineShadowCanonicalInput): RetrievalCandidateOperationBridgeResult {
  // Exactly one genuine discovery call. Its first steps require the canonical
  // issuer's WeakSet and private M1B equivalence path, even for no-basis inputs.
  const discovery = discoverRetrievalCandidates(canonical);
  const basis = canonical.retrievalBasis;
  if (!Object.isFrozen(discovery) || discovery.schemaVersion !== 1 || discovery.algorithmVersion !== 1 ||
    discovery.snapshotId !== canonical.snapshot.id || discovery.snapshotRootFingerprint !== canonical.snapshot.rootFingerprint ||
    discovery.basisIdentity !== (basis?.basisIdentity ?? null) ||
    discovery.retrievalMetadataIdentity !== (basis?.identity.retrievalMetadataIdentity ?? null) ||
    !Object.isFrozen(discovery.candidates) || discovery.candidates.length > RETRIEVAL_CANDIDATE_LIMITS.total ||
    !["candidates", "no_discovery"].includes(discovery.status) ||
    (discovery.status === "candidates") !== (discovery.candidates.length > 0) ||
    (!basis && discovery.candidates.length > 0)) invalid();
  const budget = canonical.executionBasis.policy.budget;
  const proposalCap = Math.min(RETRIEVAL_OPERATION_BRIDGE_LIMITS.proposals, RETRIEVAL_CANDIDATE_LIMITS.total,
    budget.maxOperations, budget.maxFileReads);
  // Only an initial proposal envelope, not a reservation in the actual Runner.
  // All selected proposals together fit it; real execution rechecks live usage.
  let envelope = createInvestigationBudgetState(budget);
  const accounting = { directConsidered: 0, expandedConsidered: 0, admitted: 0,
    omittedCap: 0, omittedBudget: 0, rejectedSafety: 0, rejectedIdentity: 0,
    discoveryOmitted: discovery.counters.directOmitted + discovery.counters.expandedOmitted,
    discoveryRejectedFiles: discovery.counters.rejectedFiles,
    discoveryBlockedRelationshipTargets: discovery.counters.blockedRelationshipTargets, proposalCap };
  const byId = new Map(canonical.snapshot.files.map((d) => [d.id as string, d]));
  const byPath = new Map(canonical.snapshot.files.map((d) => [d.normalizedPath, d]));
  const suggestions = new Map(basis?.suggestions.map((s) => [s.id, s]) ?? []);
  const operations: ReadFileOperation[] = [], associations: RetrievalOperationAssociation[] = [];
  const seen = new Set<string>();
  let expanded = false, lastDirect = "", lastExpanded = "";
  for (const candidate of discovery.candidates) {
    const descriptor = byId.get(candidate.fileId);
    if (!Object.isFrozen(candidate) || !descriptor || byPath.get(candidate.normalizedPath) !== descriptor ||
      candidate.snapshotId !== canonical.snapshot.id || descriptor.snapshotId !== canonical.snapshot.id ||
      descriptor.path !== candidate.normalizedPath || descriptor.normalizedPath !== candidate.normalizedPath ||
      descriptor.contentFingerprint !== candidate.descriptorFingerprint || seen.has(candidate.normalizedPath) ||
      candidate.suggestions.length < 1 || candidate.suggestions.length > 24 ||
      !Object.isFrozen(candidate.suggestions) || !Object.isFrozen(candidate.evidence) || candidate.evidence.length < 1 ||
      candidate.evidence.length > RETRIEVAL_CANDIDATE_LIMITS.evidencePerCandidate) invalid();
    seen.add(candidate.normalizedPath);
    if (candidate.discovery === "direct") {
      if (expanded || (lastDirect && compare(lastDirect, candidate.normalizedPath) >= 0)) invalid();
      lastDirect = candidate.normalizedPath; accounting.directConsidered += 1;
      if (!candidate.evidence.every((e) => e.kind === "metadata_match")) invalid();
    } else if (candidate.discovery === "expanded") {
      expanded = true;
      if (lastExpanded && compare(lastExpanded, candidate.normalizedPath) >= 0) invalid();
      lastExpanded = candidate.normalizedPath; accounting.expandedConsidered += 1;
      if (!candidate.evidence.every((e) => e.kind === "relative_import" && e.hops === 1)) invalid();
    } else invalid();
    const refs: DiscoverySuggestionReference[] = [];
    const ids = new Set<string>();
    for (const ref of candidate.suggestions) {
      const original = suggestions.get(ref.id);
      if (!Object.isFrozen(ref) || !original || ids.has(ref.id) || !PROVENANCE.has(ref.provenance) || !KINDS.has(ref.kind) ||
        original.kind !== ref.kind || original.provenance !== ref.provenance || original.parentIdentity !== ref.parentIdentity ||
        original.transformation !== ref.transformation) invalid();
      ids.add(ref.id);
      refs.push(Object.freeze({ id: ref.id, kind: ref.kind, provenance: ref.provenance,
        parentIdentity: ref.parentIdentity, transformation: ref.transformation }));
    }
    for (const e of candidate.evidence) {
      if (!Object.isFrozen(e)) invalid();
      if (e.kind === "metadata_match") { if (!ids.has(e.suggestionId)) invalid(); }
      else {
        const source = byId.get(e.sourceFileId);
        if (!source || source.snapshotId !== canonical.snapshot.id || source.normalizedPath !== e.sourcePath ||
          source.contentFingerprint !== e.sourceFingerprint || !discovery.candidates.some((c) =>
            c.fileId === source.id && c.discovery === "direct")) invalid();
      }
    }
    // Identity errors throw: no invalid present handoff becomes empty fallback.
    // Consequently rejectedIdentity is zero on every successfully returned DTO.
    if (!descriptor.readable || descriptor.generated || descriptor.secretRisk !== "none" || isSecretLikePath(descriptor.normalizedPath) ||
      pathMatchesNegativeConstraints(descriptor.normalizedPath, canonical.negativeConstraints) ||
      canonical.negativeConstraints.some((n) => n.kind === "semantic")) {
      accounting.rejectedSafety += 1; continue;
    }
    if (operations.length >= proposalCap) { accounting.omittedCap += 1; continue; }
    const seed = createDeterministicOperation(canonical.snapshot.id, {
      type: "read_file", path: descriptor.normalizedPath,
      reason: "Inspect a canonical retrieval candidate; relevance remains unproven.",
      questionIds: [], hypothesisIds: [], priority: candidate.discovery === "direct" ? 20 : 10,
      estimatedCost: { ...ZERO_OPERATION_COST }, safetyClassification: "safe",
    });
    const cost = estimateCanonicalOperationCost({ operation: seed, snapshot: canonical.snapshot });
    if (cost.fileBytes > budget.maxFileBytes || !canFitOperationCost(envelope, cost)) {
      accounting.omittedBudget += 1; continue;
    }
    const operation = validateOperation({ ...seed, estimatedCost: cost }, canonical.snapshot.id);
    if (operation.type !== "read_file") invalid();
    envelope = applyOperationCost(envelope, cost);
    Object.freeze(operation.questionIds); Object.freeze(operation.hypothesisIds); Object.freeze(operation.estimatedCost);
    operations.push(Object.freeze(operation));
    associations.push(Object.freeze({ operationId: operation.id, fileId: descriptor.id,
      normalizedPath: descriptor.normalizedPath, descriptorFingerprint: descriptor.contentFingerprint,
      discovery: candidate.discovery, suggestions: Object.freeze(refs) }));
  }
  accounting.admitted = operations.length;
  const result: RetrievalCandidateOperationBridgeResult = Object.freeze({ schemaVersion: 1, algorithmVersion: 1,
    snapshotId: discovery.snapshotId, snapshotRootFingerprint: discovery.snapshotRootFingerprint,
    basisIdentity: discovery.basisIdentity, retrievalMetadataIdentity: discovery.retrievalMetadataIdentity,
    status: operations.length ? "proposed" : "no_proposals", discoveryReason: discovery.reason,
    operations: Object.freeze(operations), associations: Object.freeze(associations), accounting: Object.freeze(accounting) });
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > RETRIEVAL_OPERATION_BRIDGE_LIMITS.resultBytes) {
    throw new RetrievalCandidateOperationBridgeError("result_bounds");
  }
  return result;
}
