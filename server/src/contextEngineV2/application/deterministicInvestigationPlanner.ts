import type {
  FactRecord,
  FileDescriptor,
  InvestigationHypothesis,
  InvestigationOperation,
  InvestigationQuestion,
  RepositoryEntity,
} from "../contracts/index.js";
import { canFitOperationCost, evaluateEvidenceRequirement } from "../domain/index.js";
import { isRepositoryRelativePath } from "../domain/invariant.js";
import {
  assertCanonicalUtcTimestamp,
  assertClosedRecord,
  assertPortableIdentifier,
  assertSafeInteger,
  assertSafeText,
  assertSortedUniqueStrings,
  cloneDomainValue,
  sortedUnique,
  stableCompare,
  stableSerialize,
} from "../domain/investigationDomainSupport.js";
import { isSecretLikeSemanticLiteral } from "../domain/semanticLiteralSafety.js";
import { compareQueuedOperations } from "./deterministicOperationQueue.js";
import type {
  DeterministicInvestigationPlan,
  DeterministicInvestigationPlanner,
  DeterministicInvestigationPlannerStep,
  DeterministicPlannerPolicy,
  DeterministicPlannerState,
  GroundedOperationSource,
  ActiveNumericNavigationSource,
  NumericNavigationProjection,
} from "./investigationRunnerTypes.js";
import { InvestigationRunnerError } from "./investigationRunnerTypes.js";
import { withCanonicalOperationCost } from "./operationCost.js";
import {
  createDeterministicOperation,
  mergeCompatibleOperations,
  operationTargetKey,
  validateOperation,
} from "./operationIdentity.js";
import { pathMatchesNegativeConstraints } from "./negativeConstraintMatcher.js";
import { isOperationRetryEligible } from "./operationRetryPolicy.js";
import { isCallbackBinding, isCallbackRegistration, isParserRouteRegistration, namesRequestedRoute } from "./routeCallbackEvidence.js";
import { selectDeterministicTaskTerms } from "./deterministicTaskTerms.js";

const POLICY_FIELDS = [
  "maxOperationsPerRound",
  "searchResultLimit",
  "maxFailedOperationRetries",
] as const;
const OPERATION_RECORD_FIELDS = [
  "operation",
  "status",
  "startedAt",
  "completedAt",
  "actualCost",
  "producedEntityIds",
  "producedFactIds",
  "producedEvidenceIds",
  "error",
] as const;
const OPERATION_COST_FIELDS = [
  "operations",
  "fileReads",
  "fileBytes",
  "parsedFiles",
  "relationshipHops",
  "plannerRounds",
  "wallTimeMs",
] as const;
const OPERATION_STATUSES = new Set([
  "proposed",
  "scheduled",
  "running",
  "completed",
  "failed",
  "skipped",
  "blocked",
  "deduplicated",
]);
const EXACT_RELATIONSHIP_PREDICATES = new Set([
  "calls",
  "contains",
  "defines_endpoint",
  "defines_route",
  "exports",
  "imports",
  "re_exports",
  "renders",
  "tests",
]);
const SOURCE_ORDER: Readonly<Record<GroundedOperationSource, number>> = {
  explicit_path: 0,
  explicit_symbol: 1,
  search_lead: 2,
  graph_fact: 3,
  numeric_navigation: 1.5,
  knowledge_gap: 4,
  snapshot_manifest: 5,
  task_token: 6,
  caller_seed: 7,
};
// The registered production manifest extractor supports package.json only.
// Keep this metadata-only predicate free of extractor/parser initialization.
const SUPPORTED_MANIFEST_PATH = /(?:^|\/)package\.json$/iu;

interface GroundedCandidate {
  operation: InvestigationOperation;
  source: GroundedOperationSource;
  /** Set only after current private-source validation, never read from a DTO. */
  continuation?: true;
}

/** Bounded relative JS/TS subset over one source snapshot, not runtime resolution.
 * Explicit suffixes stay literal; extensionless paths require one filename/index
 * candidate. No filesystem enumeration, package lookup or .js-to-.ts remapping. */
export function resolveExplicitRelativeImport(
  sourcePath: string, specifier: string, files: readonly FileDescriptor[],
): FileDescriptor | undefined {
  const sources = files.filter(file => file.normalizedPath === sourcePath && file.path === sourcePath);
  if (sources.length !== 1) return undefined;
  const source = sources[0]!;
  if (!source.readable || source.generated || source.secretRisk !== "none") return undefined;
  if (!isRepositoryRelativePath(sourcePath) || specifier.length > 512 || isSecretLikeSemanticLiteral(specifier) ||
    !/\.[cm]?[jt]sx?$/u.test(sourcePath) || !(specifier.startsWith("./") || specifier.startsWith("../")) ||
    /[\\%?#:*\p{Cc}\p{Cf}]/u.test(specifier) || specifier.endsWith("/")) return undefined;
  const parts = sourcePath.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === ".") continue;
    if (part === "..") { if (!parts.length) return undefined; parts.pop(); }
    else { if (!part) return undefined; parts.push(part); }
  }
  const path = parts.join("/");
  if (!isRepositoryRelativePath(path)) return undefined;
  const explicit = /\.[cm]?[jt]sx?$/u.test(path);
  if (!explicit && /\.[^/]+$/u.test(path)) return undefined;
  const suffixes = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"];
  const paths = new Set(explicit ? [path] : suffixes.flatMap(suffix => [path + suffix, `${path}/index${suffix}`]));
  const targets = files.filter(file => paths.has(file.normalizedPath) && file.path === file.normalizedPath);
  if (targets.length !== 1) return undefined;
  const target = targets[0]!;
  return target.snapshotId === source.snapshotId && target.readable && !target.generated && target.secretRisk === "none"
    ? target : undefined;
}

function validNumericNavigationProjection(lead: NumericNavigationProjection, state: DeterministicPlannerState): boolean {
  if ((lead.profile !== "request_owned_numeric_navigation_projection/1" && lead.profile !== "request_owned_numeric_decision_navigation_projection/1") || lead.snapshotId !== state.snapshotId ||
    lead.source.snapshotId !== state.snapshotId || state.repositoryChanged ||
    lead.acceptance !== "unaccepted_local_candidate" || lead.authority !== "none") return false;
  const source = fileForPath(state, lead.source.path);
  const target = resolveExplicitRelativeImport(lead.source.path, lead.moduleSpecifier, state.snapshot.files);
  if (!source || source.id !== lead.source.fileId || source.contentFingerprint !== lead.source.contentFingerprint ||
    !target || target.id !== lead.targetFileId || target.normalizedPath !== lead.targetPath || target.snapshotId !== state.snapshotId ||
    target.contentFingerprint !== lead.targetFingerprint || !target.readable || target.generated || target.secretRisk !== "none" ||
    target.id === source.id || pathMatchesNegativeConstraints(target.normalizedPath, state.negativeConstraints)) return false;
  const continuation = lead.continuation;
  if (continuation && continuation.type !== "read_file" && continuation.type !== "parse_file") return false;
  const targetRecords = state.operationRecords.filter((r) =>
    (r.operation.type === "read_file" || r.operation.type === "parse_file") && r.operation.path === target.normalizedPath);
  if (continuation?.type === "parse_file") {
    const predecessor = targetRecords[0];
    if (targetRecords.length !== 1 || !predecessor || predecessor.operation.id !== continuation.readOperationId ||
      predecessor.operation.type !== "read_file" || predecessor.status !== "completed" ||
      predecessor.actualCost?.fileReads !== 1 || predecessor.actualCost.fileBytes !== target.sizeBytes ||
      stableSerialize(predecessor.operation.questionIds) !== stableSerialize(lead.questionIds) ||
      stableSerialize(predecessor.operation.hypothesisIds) !== stableSerialize(lead.hypothesisIds) ||
      state.operationRecords.findIndex((r) => r.operation.id === lead.parseOperationId) >= state.operationRecords.indexOf(predecessor)) return false;
  } else if (targetRecords.length || state.operationCandidates.some((op) =>
    (op.type === "read_file" || op.type === "parse_file") && op.path === target.normalizedPath)) return false;
  const reads = state.operationRecords.filter((r) => r.operation.id === lead.readOperationId && r.status === "completed" && r.operation.type === "read_file" && r.operation.path === source.normalizedPath);
  const parses = state.operationRecords.filter((r) => r.operation.id === lead.parseOperationId && r.status === "completed" && r.operation.type === "parse_file" && r.operation.path === source.normalizedPath);
  if (reads.length !== 1 || parses.length !== 1) return false;
  const read = reads[0]!, parse = parses[0]!;
  if (state.operationRecords.indexOf(read) >= state.operationRecords.indexOf(parse) || read.actualCost?.fileBytes !== lead.source.sourceBytes ||
    parse.actualCost?.fileBytes !== 0 || parse.actualCost.fileReads !== 0 ||
    stableSerialize(lead.questionIds) !== stableSerialize(parse.operation.questionIds) ||
    stableSerialize(lead.hypothesisIds) !== stableSerialize(parse.operation.hypothesisIds)) return false;
  const ids = [lead.numericFactId, lead.definitionFactId, lead.relationshipFactId];
  if (!ids.every((id) => parse.producedFactIds.some((producedId) => producedId === id))) return false;
  const numeric = state.facts.find((f) => f.id === lead.numericFactId && f.status === "active" && f.provenance.operationId === lead.parseOperationId);
  const definition = state.facts.find((f) => f.id === lead.definitionFactId && f.status === "active" && f.kind === "relation" && f.predicate === "contains" && f.provenance.operationId === lead.parseOperationId);
  const relationship = state.facts.find((f) => f.id === lead.relationshipFactId && f.status === "active" && f.kind === "relation" && f.predicate === "imports" && f.provenance.operationId === lead.parseOperationId);
  const value = numeric?.kind === "fact" && numeric.object.type === "json" ? numeric.object.value : undefined;
  // Metadata-only dispatch: no new extractor/parser in the default closure.
  const expectedProfile = lead.profile === "request_owned_numeric_decision_navigation_projection/1" ? "numeric_decision_return/1" : "numeric_guard_return/1";
  if (!numeric || !definition || !relationship || relationship.kind !== "relation" || !value || typeof value !== "object" || Array.isArray(value) ||
    numeric.predicate !== expectedProfile || (expectedProfile === "numeric_decision_return/1" && value.schema !== expectedProfile) || !("sourceTextSha256" in value) || !("sourceBytes" in value) ||
    value.sourceTextSha256 !== lead.source.sourceTextSha256 || value.sourceBytes !== lead.source.sourceBytes ||
    relationship.subject.fileId !== source.id || relationship.object.attributes?.moduleSpecifier !== lead.moduleSpecifier ||
    relationship.source.kind !== "source_span" || relationship.source.fileId !== source.id || relationship.source.snapshotId !== state.snapshotId ||
    relationship.source.contentFingerprint !== source.contentFingerprint) return false;
  // A read is useful only if the bounded read->parse pair can still fit.
  // This is not a reservation or permission to preempt critical work.
  return canFitOperationCost(state.budgetState, continuation?.type === "parse_file"
    ? { operations: 1, fileReads: 0, fileBytes: 0, parsedFiles: 1, relationshipHops: 0, plannerRounds: 1, wallTimeMs: 0 }
    : { operations: 2, fileReads: 1, fileBytes: target.sizeBytes, parsedFiles: 1, relationshipHops: 0, plannerRounds: 2, wallTimeMs: 0 });
}

function validatePolicy(policy: DeterministicPlannerPolicy): void {
  assertClosedRecord(policy, POLICY_FIELDS, POLICY_FIELDS, "Deterministic planner policy");
  assertSafeInteger(policy.maxOperationsPerRound, "Planner operations per round", {
    positive: true,
  });
  assertSafeInteger(policy.searchResultLimit, "Planner search result limit", {
    positive: true,
  });
  assertSafeInteger(policy.maxFailedOperationRetries, "Planner failed retry limit");
}

function validateOperationRecords(state: DeterministicPlannerState): void {
  for (const record of state.operationRecords) {
    assertClosedRecord(
      record,
      OPERATION_RECORD_FIELDS,
      ["operation", "status", "producedEntityIds", "producedFactIds", "producedEvidenceIds"],
      "Investigation operation record",
    );
    validateOperation(record.operation, state.snapshotId);
    if (!OPERATION_STATUSES.has(record.status)) {
      throw new InvestigationRunnerError(
        "invalid_input",
        "Investigation operation status is unsupported.",
      );
    }
    if (record.startedAt !== undefined) {
      assertCanonicalUtcTimestamp(record.startedAt, "Operation start timestamp");
    }
    if (record.completedAt !== undefined) {
      assertCanonicalUtcTimestamp(record.completedAt, "Operation completion timestamp");
    }
    if (record.actualCost !== undefined) {
      assertClosedRecord(
        record.actualCost,
        OPERATION_COST_FIELDS,
        OPERATION_COST_FIELDS,
        "Operation actual cost",
      );
      OPERATION_COST_FIELDS.forEach((field) =>
        assertSafeInteger(record.actualCost![field], `Operation actual cost ${field}`),
      );
    }
    for (const [ids, label] of [
      [record.producedEntityIds, "Operation entity ids"],
      [record.producedFactIds, "Operation fact ids"],
      [record.producedEvidenceIds, "Operation evidence ids"],
    ] as const) {
      assertSortedUniqueStrings(ids, label);
      ids.forEach((id) => assertPortableIdentifier(id, label));
    }
    if (record.error !== undefined) {
      assertClosedRecord(
        record.error,
        ["code", "message", "retryable"],
        ["code", "message", "retryable"],
        "Operation safe error",
      );
      assertPortableIdentifier(record.error.code, "Operation error code");
      assertSafeText(record.error.message, "Operation error message");
      if (typeof record.error.retryable !== "boolean") {
        throw new InvestigationRunnerError(
          "invalid_input",
          "Operation error retryable flag must be boolean.",
        );
      }
    }
  }
}

function fileForPath(
  state: DeterministicPlannerState,
  path: string,
): FileDescriptor | undefined {
  return state.snapshot.files.find((file) => file.normalizedPath === path);
}

function verifiedReadExists(
  state: DeterministicPlannerState,
  path: string,
): boolean {
  return state.operationRecords.some(
    (record) =>
      record.status === "completed" &&
      record.operation.type === "read_file" &&
      record.operation.path === path,
  );
}

function purposeForFact(
  fact: FactRecord,
  state: DeterministicPlannerState,
): { questionIds: InvestigationQuestion["id"][]; hypothesisIds: InvestigationHypothesis["id"][] } {
  const operationId = fact.provenance.operationId;
  const record = operationId
    ? state.operationRecords.find((candidate) => candidate.operation.id === operationId)
    : undefined;
  if (record) {
    return {
      questionIds: sortedUnique(record.operation.questionIds),
      hypothesisIds: sortedUnique(record.operation.hypothesisIds),
    };
  }
  const hypothesisIds = sortedUnique(
    state.hypotheses
      .filter((hypothesis) => {
        const claim = state.claims.find((candidate) => candidate.id === hypothesis.claimId);
        return claim?.derivation.inputFactIds.includes(fact.id) ?? false;
      })
      .map((hypothesis) => hypothesis.id),
  );
  return { questionIds: [], hypothesisIds };
}

function normalizeModuleQuery(value: string): string | null {
  if (isSecretLikeSemanticLiteral(value)) return null;
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//u, "");
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    normalized.includes("\0") ||
    normalized.split("/").some((segment) => segment === "" ||
      (segment === ".." && !value.startsWith("./") && !value.startsWith("../")))
  ) {
    return null;
  }
  const final = normalized.split("/").at(-1)?.replace(/\.(?:[cm]?[jt]sx?|json)$/iu, "");
  return final && final.length > 0 ? final : null;
}

export function moduleSpecifierFromFact(fact: FactRecord): string | null {
  if (fact.kind !== "relation") return null;
  const value = fact.object.attributes?.moduleSpecifier;
  return typeof value === "string" ? normalizeModuleQuery(value) : null;
}

function createCandidate(
  state: DeterministicPlannerState,
  source: GroundedOperationSource,
  seed: Parameters<typeof createDeterministicOperation>[1],
): GroundedCandidate {
  const operation = createDeterministicOperation(state.snapshotId, seed);
  return {
    operation: withCanonicalOperationCost({
      operation,
      snapshot: state.snapshot,
      hasVerifiedReadCache:
        (operation.type === "parse_file" || operation.type === "inspect_manifest") &&
        verifiedReadExists(state, operation.path),
    }),
    source,
  };
}

function operationIsGrounded(
  operation: InvestigationOperation,
  state: DeterministicPlannerState,
): boolean {
  switch (operation.type) {
    case "read_file":
    case "read_range":
    case "parse_file":
    case "inspect_manifest":
      return (operation.type !== "inspect_manifest" || SUPPORTED_MANIFEST_PATH.test(operation.path)) &&
        fileForPath(state, operation.path) !== undefined &&
        !pathMatchesNegativeConstraints(operation.path, state.negativeConstraints);
    case "follow_relationship":
      return state.entities.some((entity) => entity.id === operation.fromEntityId) &&
        operation.predicates.every((predicate) => EXACT_RELATIONSHIP_PREDICATES.has(predicate));
    case "evaluate_absence":
      return !state.snapshot.truncation.truncated &&
        operation.scopes.length > 0 &&
        operation.scopes.every(
          (scope) =>
            !pathMatchesNegativeConstraints(scope, state.negativeConstraints),
        ) &&
        operation.scopes.every((scope) =>
          state.snapshot.files.some(
            (file) =>
              file.normalizedPath === scope || file.normalizedPath.startsWith(`${scope}/`),
          ),
        );
    case "inspect_git_context":
      return false;
    case "search_paths":
    case "search_symbols":
    case "search_text":
      return operation.query.length > 0 && !isSecretLikeSemanticLiteral(operation.query);
  }
}

function synthesizeGroundedCandidates(
  state: DeterministicPlannerState,
  navigation: readonly NumericNavigationProjection[] = [],
): GroundedCandidate[] {
  const candidates: GroundedCandidate[] = state.operationCandidates.map((raw) => {
    const operation = validateOperation(raw, state.snapshotId);
    return {
      operation: withCanonicalOperationCost({
        operation,
        snapshot: state.snapshot,
        hasVerifiedReadCache:
          (operation.type === "parse_file" || operation.type === "inspect_manifest") &&
          verifiedReadExists(state, operation.path),
      }),
      source:
        operation.reason === "Verify a snapshot-grounded repository search lead." ||
        operation.reason === "Extract deterministic facts from snapshot-verified content." ||
        operation.reason === "Verify a bounded absence-search result."
          ? "search_lead" as const
          : "caller_seed" as const,
    };
  });
  const openQuestions = state.questions.filter((question) => question.status !== "answered");

  for (const target of state.explicitTargets) {
    if (target.kind === "path") {
      const file = fileForPath(state, target.path);
      if (
        !file ||
        pathMatchesNegativeConstraints(file.normalizedPath, state.negativeConstraints)
      ) continue;
      candidates.push(createCandidate(state, "explicit_path", {
        type: "read_file",
        path: file.normalizedPath,
        reason: "Verify an explicit path against the active snapshot.",
        questionIds: sortedUnique(openQuestions.map((question) => question.id)),
        hypothesisIds: sortedUnique(state.hypotheses.filter((item) => item.status === "open").map((item) => item.id)),
        priority: 100,
        estimatedCost: { operations: 1, fileReads: 1, fileBytes: file.sizeBytes, parsedFiles: 0, relationshipHops: 0, plannerRounds: 0, wallTimeMs: 0 },
        safetyClassification: !file.readable || file.secretRisk === "known" ? "blocked" : "safe",
      }));
    } else if (!isSecretLikeSemanticLiteral(target.symbol)) {
      candidates.push(createCandidate(state, "explicit_symbol", {
        type: "search_symbols",
        query: target.symbol,
        reason: "Search an explicit symbol from the structured request.",
        questionIds: sortedUnique(openQuestions.map((question) => question.id)),
        hypothesisIds: sortedUnique(state.hypotheses.filter((item) => item.status === "open").map((item) => item.id)),
        priority: 100,
        estimatedCost: { operations: 1, fileReads: 0, fileBytes: 0, parsedFiles: 0, relationshipHops: 0, plannerRounds: 0, wallTimeMs: 0 },
        safetyClassification: "safe",
      }));
    }
  }

  const taskTokens = selectDeterministicTaskTerms(state.taskUnderstanding?.normalizedTask);
  for (const question of openQuestions.filter((item) => item.priority === "critical")) {
    const token = taskTokens[0];
    if (!token) continue;
    const hypothesisIds = sortedUnique(
      state.knowledgeGaps
        .filter((gap) =>
          gap.status === "open" &&
          (gap.question === question.text ||
            gap.suggestedOperations.some((proposal) => proposal.questionIds.includes(question.id))),
        )
        .flatMap((gap) => gap.relatedHypothesisIds),
    );
    candidates.push(createCandidate(state, "task_token", {
      type: "search_text",
      query: token,
      reason: "Search an exact token grounded in the structured task understanding.",
      questionIds: [question.id],
      hypothesisIds,
      priority: 90,
      estimatedCost: { operations: 1, fileReads: 0, fileBytes: 0, parsedFiles: 0, relationshipHops: 0, plannerRounds: 0, wallTimeMs: 0 },
      safetyClassification: "safe",
    }));
  }

  const manifestQuestions = openQuestions.filter((question) =>
    new Set(["constraint", "data_flow", "owner", "risk"]).has(question.category),
  );
  if (manifestQuestions.length > 0) {
    for (const file of state.snapshot.files.filter((candidate) =>
      candidate.kind === "configuration" &&
      SUPPORTED_MANIFEST_PATH.test(candidate.normalizedPath) &&
      !pathMatchesNegativeConstraints(
        candidate.normalizedPath,
        state.negativeConstraints,
      ),
    )) {
      candidates.push(createCandidate(state, "snapshot_manifest", {
        type: "inspect_manifest",
        path: file.normalizedPath,
        reason: "Inspect a manifest descriptor present in the active snapshot.",
        questionIds: sortedUnique(manifestQuestions.map((question) => question.id)),
        hypothesisIds: sortedUnique(state.hypotheses.filter((item) => item.status === "open").map((item) => item.id)),
        priority: 60,
        estimatedCost: { operations: 1, fileReads: 1, fileBytes: file.sizeBytes, parsedFiles: 1, relationshipHops: 0, plannerRounds: 0, wallTimeMs: 0 },
        safetyClassification: !file.readable || file.secretRisk === "known" ? "blocked" : "safe",
      }));
    }
  }

  for (const gap of state.knowledgeGaps.filter((candidate) => candidate.status === "open")) {
    const questionIds = sortedUnique(gap.suggestedOperations.flatMap((proposal) => proposal.questionIds));
    const hypothesisIds = sortedUnique(gap.relatedHypothesisIds);
    const predicates = sortedUnique(
      state.hypotheses
        .filter((hypothesis) => hypothesisIds.includes(hypothesis.id))
        .flatMap((hypothesis) =>
          hypothesis.requiredEvidence.flatMap((requirement) => requirement.acceptedFactPredicates ?? []),
        )
        .filter((predicate) => EXACT_RELATIONSHIP_PREDICATES.has(predicate)),
    );
    for (const entityId of gap.relatedEntityIds) {
      if (!state.entities.some((entity) => entity.id === entityId) || predicates.length === 0) continue;
      candidates.push(createCandidate(state, "knowledge_gap", {
        type: "follow_relationship",
        fromEntityId: entityId,
        predicates,
        maxHops: 1,
        reason: "Follow exact graph relationships grounded by a blocking knowledge gap.",
        questionIds,
        hypothesisIds,
        priority: gap.blocks.length > 0 ? 80 : 50,
        estimatedCost: { operations: 1, fileReads: 0, fileBytes: 0, parsedFiles: 0, relationshipHops: 1, plannerRounds: 0, wallTimeMs: 0 },
        safetyClassification: "safe",
      }));
    }
    const token = taskTokens[0];
    if (
      token &&
      gap.suggestedOperations.some((proposal) =>
        new Set(["search_paths", "search_symbols", "search_text"]).has(proposal.type),
      )
    ) {
      candidates.push(createCandidate(state, "knowledge_gap", {
        type: "search_text",
        query: token,
        reason: "Resolve a suggested search through a grounded task token.",
        questionIds,
        hypothesisIds,
        priority: gap.blocks.length > 0 ? 80 : 50,
        estimatedCost: { operations: 1, fileReads: 0, fileBytes: 0, parsedFiles: 0, relationshipHops: 0, plannerRounds: 0, wallTimeMs: 0 },
        safetyClassification: "safe",
      }));
    }
  }

  for (const fact of state.facts.filter(
    (candidate) =>
      candidate.status === "active" &&
      candidate.kind === "relation" &&
      EXACT_RELATIONSHIP_PREDICATES.has(candidate.predicate),
  )) {
    const purpose = purposeForFact(fact, state);
    candidates.push(createCandidate(state, "graph_fact", {
      type: "follow_relationship",
      fromEntityId: fact.subject.id,
      predicates: [fact.predicate],
      maxHops: 1,
      reason: "Follow an exact active relationship already present in the graph.",
      questionIds: purpose.questionIds,
      hypothesisIds: purpose.hypothesisIds,
      priority: 55,
      estimatedCost: { operations: 1, fileReads: 0, fileBytes: 0, parsedFiles: 0, relationshipHops: 1, plannerRounds: 0, wallTimeMs: 0 },
      safetyClassification: "safe",
    }));
    const moduleQuery = moduleSpecifierFromFact(fact);
    if (moduleQuery) {
      candidates.push(createCandidate(state, "graph_fact", {
        type: "search_paths",
        query: moduleQuery,
        reason: "Resolve an exact module specifier observed in an active relationship fact.",
        questionIds: purpose.questionIds,
        hypothesisIds: purpose.hypothesisIds,
        priority: 65,
        estimatedCost: { operations: 1, fileReads: 0, fileBytes: 0, parsedFiles: 0, relationshipHops: 0, plannerRounds: 0, wallTimeMs: 0 },
        safetyClassification: "safe",
      }));
    }
  }

  // Only the constructor-owned active source can supply these projections.
  // Defensively recheck their data against the cloned current planning state.
  for (const lead of navigation.slice(0, 16)) {
    if (!validNumericNavigationProjection(lead, state)) continue;
    const type = lead.continuation?.type ?? "read_file";
    const common = {
      path: lead.targetPath,
      questionIds: [...lead.questionIds], hypothesisIds: [...lead.hypothesisIds], priority: 85,
      estimatedCost: { operations: 1, fileReads: type === "read_file" ? 1 : 0, fileBytes: 0, parsedFiles: type === "parse_file" ? 1 : 0, relationshipHops: 0, plannerRounds: 0, wallTimeMs: 0 },
      safetyClassification: "safe" as const,
    };
    const candidate = type === "read_file"
      ? createCandidate(state, "numeric_navigation", { ...common, type: "read_file",
        reason: "Inspect an exact source import from a current admitted local behavior candidate; ownership remains unproven." })
      : createCandidate(state, "search_lead", { ...common, type: "parse_file",
        reason: "Extract deterministic facts from snapshot-verified content." });
    candidates.push({ ...candidate, continuation: true });
  }

  const byTarget = new Map<string, GroundedCandidate[]>();
  for (const candidate of candidates) {
    if (!operationIsGrounded(candidate.operation, state)) continue;
    const key = `${candidate.operation.type}\0${operationTargetKey(candidate.operation)}`;
    byTarget.set(key, [...(byTarget.get(key) ?? []), candidate]);
  }
  return [...byTarget.values()]
    .map((group) => {
      const operation = mergeCompatibleOperations(
        state.snapshotId,
        group.map((candidate) => candidate.operation),
      )[0]!;
      const source = [...group]
        .map((candidate) => candidate.source)
        .sort((left, right) => SOURCE_ORDER[left] - SOURCE_ORDER[right])[0]!;
      return { operation, source, ...(group.some((candidate) => candidate.continuation) ? { continuation: true as const } : {}) };
    })
    .sort((left, right) => compareQueuedOperations(left.operation, right.operation));
}

function matchesHypothesis(
  operation: InvestigationOperation,
  hypothesis: InvestigationHypothesis,
): boolean {
  return operation.hypothesisIds.includes(hypothesis.id);
}

function gapMatchesOperation(
  operation: InvestigationOperation,
  gap: DeterministicPlannerState["knowledgeGaps"][number],
): boolean {
  return gap.relatedHypothesisIds.some((id) => operation.hypothesisIds.includes(id)) ||
    gap.relatedEntityIds.some(
      (id) => operation.type === "follow_relationship" && operation.fromEntityId === id,
    ) ||
    gap.suggestedOperations.some(
      (proposal) =>
        proposal.type === operation.type &&
        proposal.questionIds.every((id) => operation.questionIds.includes(id)) &&
        proposal.hypothesisIds.every((id) => operation.hypothesisIds.includes(id)),
    );
}

function operationTier(
  candidate: GroundedCandidate,
  state: DeterministicPlannerState,
): number {
  const operation = candidate.operation;
  if (candidate.source === "explicit_path" || candidate.source === "explicit_symbol") return 0;
  const questionsById = new Map(state.questions.map((question) => [question.id, question]));
  if (operation.questionIds.some((id) => {
    const question = questionsById.get(id);
    return question?.priority === "critical" && question.status !== "answered";
  })) return 1;
  const hypothesesById = new Map(state.hypotheses.map((item) => [item.id, item]));
  const blockingClaims = new Set(
    state.contradictions
      .filter((item) => item.status === "open" && item.severity === "blocking")
      .map((item) => item.claimId),
  );
  if (operation.hypothesisIds.some((id) => {
    const hypothesis = hypothesesById.get(id);
    return hypothesis ? blockingClaims.has(hypothesis.claimId) : false;
  })) return 2;
  if (state.knowledgeGaps.some(
    (gap) => gap.status === "open" && gap.blocks.length > 0 && gapMatchesOperation(operation, gap),
  )) return 3;
  const claimsById = new Map(state.claims.map((claim) => [claim.id, claim]));
  for (const hypothesis of state.hypotheses) {
    if (hypothesis.status !== "open" || !matchesHypothesis(operation, hypothesis)) continue;
    const claim = claimsById.get(hypothesis.claimId);
    if (!claim) continue;
    const supporting = state.evidence.filter(
      (record) => record.claimId === claim.id && record.role === "supports",
    );
    if (hypothesis.requiredEvidence.some(
      (requirement) => requirement.required && !evaluateEvidenceRequirement({
        requirement,
        evidence: supporting,
        facts: state.facts,
        snapshotId: state.snapshotId,
        role: "supports",
      }).satisfied,
    )) return 4;
  }
  // Revalidated request-owned continuation follows all existing tiers 0..4;
  // only optional relationship expansion/context may yield to it.
  if (candidate.continuation) return 4.5;
  if (operation.type === "follow_relationship") return 5;
  if (operation.questionIds.some((id) => {
    const category = questionsById.get(id)?.category;
    return category === "test_coverage" || category === "constraint";
  })) return 6;
  return 7;
}

function rationaleForTier(tier: number | undefined): string {
  switch (tier) {
    case 0: return "Verify an explicit snapshot-grounded target.";
    case 1: return "Resolve the highest-priority open critical repository question.";
    case 2: return "Resolve a blocking deterministic contradiction.";
    case 3: return "Resolve a blocking repository knowledge gap.";
    case 4: return "Gather required evidence for the highest-priority open hypothesis.";
    case 4.5: return "Complete a revalidated request-owned source read/parse continuation.";
    case 5: return "Expand an exact active repository relationship.";
    case 6: return "Gather bounded test or constraint evidence.";
    case 7: return "Gather optional grounded repository context.";
    default: return "No productive grounded deterministic operation remains.";
  }
}

export function deriveGroundedOperationCandidates(
  rawState: Readonly<DeterministicPlannerState>,
): Array<GroundedCandidate> {
  const state = cloneDomainValue(rawState as DeterministicPlannerState);
  validatePolicy(state.policy);
  validateOperationRecords(state);
  return synthesizeGroundedCandidates(state).map(cloneDomainValue);
}

function requestedCallbackContinuation(state: DeterministicPlannerState) {
  const task = state.taskUnderstanding?.normalizedTask;
  if (!task) return undefined;
  const routes = state.facts.filter(isParserRouteRegistration).filter(route =>
    route.status === "active" && route.snapshotId === state.snapshotId && namesRequestedRoute(route, task));
  if (routes.length !== 1) return undefined;
  const route = routes[0]!;
  const callbacks = state.facts.filter(fact => isCallbackRegistration(route, fact));
  if (callbacks.length !== 1) return undefined;
  const callback = callbacks[0]!;
  const binding = state.facts.find(fact => isCallbackBinding(callback, fact) &&
    fact.predicate === "imports" && fact.subject.id === route.subject.id);
  if (!binding || binding.kind !== "relation" || binding.source.kind !== "source_span") return undefined;
  const { path, fileId, contentFingerprint } = binding.source;
  const query = moduleSpecifierFromFact(binding);
  const specifier = binding.object.attributes?.moduleSpecifier;
  const source = fileForPath(state, path);
  if (!query || typeof specifier !== "string" || source?.id !== fileId ||
      source.contentFingerprint !== contentFingerprint ||
      !state.operationRecords.some(record => record.status === "completed" &&
        record.operation.type === "parse_file" && record.operation.path === path &&
        record.operation.id === binding.provenance.operationId &&
        [route, callback, binding].every(fact => record.producedFactIds.includes(fact.id)))) return undefined;
  const target = resolveExplicitRelativeImport(path, specifier, state.snapshot.files);
  if (!target || pathMatchesNegativeConstraints(target.normalizedPath, state.negativeConstraints)) return undefined;
  const resolved = state.operationRecords.some(record => record.status === "completed" &&
    record.operation.type === "search_paths" && record.operation.query === query);
  return (operation: InvestigationOperation): boolean => {
    if (operation.type === "follow_relationship") {
      return operation.fromEntityId === binding.subject.id && operation.maxHops === 1 &&
        operation.predicates.length === 1 && operation.predicates[0] === binding.predicate;
    }
    if (operation.type === "search_paths") return operation.query === query;
    return resolved && (operation.type === "read_file" || operation.type === "parse_file") &&
      operation.path === target.normalizedPath;
  };
}

function planFromGroundedCandidates(
  state: DeterministicPlannerState,
  candidates: readonly GroundedCandidate[],
  requestOwnedPurpose: boolean,
): DeterministicInvestigationPlan {
  const questionIds = new Set(state.questions.map((question) => question.id));
  const hypothesisIds = new Set(state.hypotheses.map((hypothesis) => hypothesis.id));
  for (const candidate of candidates) {
    if (
      candidate.operation.questionIds.some((id) => !questionIds.has(id)) ||
      candidate.operation.hypothesisIds.some((id) => !hypothesisIds.has(id))
    ) {
      throw new InvestigationRunnerError(
        "invalid_input",
        "Operation purpose references an unknown question or hypothesis.",
      );
    }
  }
  const skipped: InvestigationOperation["id"][] = [];
  const eligible = candidates.filter((candidate) => {
    const operation = candidate.operation;
    const onlyResolvedGapGrounding = state.knowledgeGaps.some(
      (gap) => gap.status !== "open" && gapMatchesOperation(operation, gap),
    ) && !state.knowledgeGaps.some(
      (gap) => gap.status === "open" && gapMatchesOperation(operation, gap),
    ) && !operation.questionIds.some((id) =>
      state.questions.some((question) => question.id === id && question.status !== "answered"),
    ) && !operation.hypothesisIds.some((id) =>
      state.hypotheses.some((hypothesis) => hypothesis.id === id && hypothesis.status === "open"),
    );
    const retryEligible = isOperationRetryEligible({
      operation,
      operationRecords: state.operationRecords,
      maxFailedOperationRetries: state.policy.maxFailedOperationRetries,
      budgetState: state.budgetState,
      grounded: operationIsGrounded(operation, state),
      repositoryChanged: state.repositoryChanged,
    });
    if (!retryEligible || onlyResolvedGapGrounding) skipped.push(operation.id);
    return retryEligible && !onlyResolvedGapGrounding;
  });
  const callbackContinuation = requestOwnedPurpose ? requestedCallbackContinuation(state) : undefined;
  const ranked = eligible
    .map((candidate) => {
      const tier = operationTier(candidate, state);
      const { operation } = candidate;
      const preferred = tier === 1 && operation.safetyClassification === "safe" &&
        state.questions.some(question => question.category === "owner" && question.priority === "critical" &&
          question.status !== "answered" && operation.questionIds.includes(question.id)) &&
        callbackContinuation?.(operation) === true && canFitOperationCost(state.budgetState, operation.estimatedCost);
      return { candidate, tier, preferred };
    })
    .sort((left, right) => left.tier - right.tier || Number(right.preferred) - Number(left.preferred) ||
      compareQueuedOperations(left.candidate.operation, right.candidate.operation));
  let selected = ranked.slice(0, state.policy.maxOperationsPerRound);
  const first = ranked[0];
  if (first?.preferred) {
    // Give the admitted continuation one turn without the Runner queue
    // reordering it behind generic leads. Leave those leads for fallback.
    selected = [first];
  } else if (requestOwnedPurpose && first) {
    // This runs AFTER the private purpose, grounding, retry and resolved-gap
    // filters. A completed read record is navigation evidence, never a grant:
    // canPlan and Runner's opaque ticket/read digest checks still own authority.
    const tied = ranked.filter(({ candidate, tier }) => tier === first.tier &&
      candidate.operation.priority === first.candidate.operation.priority);
    const read = tied.find(({ candidate }) => candidate.operation.type === "read_file");
    const parse = tied.find(({ candidate }) => {
      const operation = candidate.operation;
      return operation.type === "parse_file" && state.operationRecords.some(record =>
        record.status === "completed" && record.operation.type === "read_file" &&
        record.operation.path === operation.path &&
        operation.questionIds.length > 0 && operation.hypothesisIds.length > 0 &&
        operation.questionIds.every(id => record.operation.questionIds.includes(id)) &&
        operation.hypothesisIds.every(id => record.operation.hypothesisIds.includes(id)));
    });
    if (read && parse && (first.candidate.operation.type === "read_file" ||
        first.candidate.operation.type === "parse_file")) {
      const previous = state.operationRecords.filter(record =>
        (record.status === "completed" || record.status === "failed" || record.status === "blocked") &&
        (record.operation.type === "read_file" || record.operation.type === "parse_file")).at(-1);
      // One competing operation per turn also bounds batched policies: the
      // Runner's ordinary queue cannot reorder a chosen parse behind reads.
      // A parse attempt yields the next tied turn to a read, including failure.
      selected = [previous?.operation.type === "parse_file" ? read : parse];
    }
  }
  const operations = selected.map(({ candidate }) => cloneDomainValue(candidate.operation));
  return {
    rationale: rationaleForTier(selected[0]?.tier),
    operations,
    skippedDuplicateOperationIds: sortedUnique(skipped),
    consideredQuestionIds: sortedUnique(operations.flatMap((operation) => operation.questionIds)),
    consideredHypothesisIds: sortedUnique(operations.flatMap((operation) => operation.hypothesisIds)),
    consideredKnowledgeGapIds: sortedUnique(
      state.knowledgeGaps
        .filter((gap) => gap.status === "open" && operations.some((operation) => gapMatchesOperation(operation, gap)))
        .map((gap) => gap.id),
    ),
    synthesizedOperationSources: selected.map(({ candidate }) => ({
      operationId: candidate.operation.id,
      source: candidate.source,
    })),
    productive: operations.length > 0,
  };
}

function prepareNextOperations(
  rawState: Readonly<DeterministicPlannerState>,
  navigationSource?: ActiveNumericNavigationSource,
  purposeEligible?: (operation: InvestigationOperation) => boolean,
): DeterministicInvestigationPlannerStep {
  // Authenticate against original request-owned references BEFORE DTO cloning.
  const navigation = navigationSource?.(rawState) ?? [];
  const state = cloneDomainValue(rawState as DeterministicPlannerState);
  validatePolicy(state.policy);
  validateOperationRecords(state);
  const candidates = synthesizeGroundedCandidates(state, navigation)
    .filter(candidate => purposeEligible?.(candidate.operation) ?? true);
  return cloneDomainValue({
    // Do not downgrade unselected private continuations to ordinary seeds.
    // The active request source must reissue/revalidate them next round.
    groundedOperationCandidates: candidates.filter((candidate) => !candidate.continuation).map((candidate) => candidate.operation),
    plan: planFromGroundedCandidates(state, candidates, purposeEligible !== undefined),
  });
}

export function createDeterministicInvestigationPlanner(
  navigationSource?: ActiveNumericNavigationSource,
  purposeEligible?: (operation: InvestigationOperation) => boolean,
): DeterministicInvestigationPlanner {
  const prepare = (state: Readonly<DeterministicPlannerState>) => prepareNextOperations(state, navigationSource, purposeEligible);
  return {
    prepareNextOperations: prepare,
    proposeNextOperations(rawState) {
      return prepare(rawState).plan;
    },
  };
}
