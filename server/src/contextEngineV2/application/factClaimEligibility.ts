import type {
  ClaimRecord,
  FactRecord,
  InvestigationHypothesis,
  InvestigationOperation,
  InvestigationOperationRecord,
  InvestigationRequest,
  RepositoryEntity,
  RepositorySnapshot,
} from "../contracts/index.js";
import { REGISTERED_CALLBACK_PREDICATE } from "../contracts/routeCallback.js";
import { sortedUnique, stableCompare } from "../domain/investigationDomainSupport.js";
import { isFileBackedDefinitionFact } from "./entityRolePolicy.js";
import { pathMatchesNegativeConstraints } from "./negativeConstraintMatcher.js";
import {
  DOCUMENT_IDENTITY_PREDICATE,
  isExactDocumentIdentityFact,
} from "./documentIdentity.js";
import {
  CONFIGURATION_IDENTITY_PREDICATE,
  isExactConfigurationIdentityFact,
} from "./configurationIdentity.js";
import {
  SOURCE_IDENTITY_PREDICATE,
  isExactExplicitSourceTarget,
  isExactSourceIdentityFact,
} from "./sourceIdentity.js";
import { deterministicSourcePathOwnerHypothesisId } from "./deterministicInvestigationInterpreter.js";
import { isParserRouteRegistration } from "./routeCallbackEvidence.js";
import { deriveAuthenticatedRouteOwner } from "./routeCallbackOwner.js";
import {
  buildStrictBoundedRelationshipChainsFromPrepared,
  prepareStrictRelationshipAdjacency,
  type PreparedStrictRelationshipAdjacency,
  type StrictRelationshipAdjacencyDiagnostics,
} from "./strictRelationshipChain.js";

const CLAIM_PREDICATES: Readonly<Record<ClaimRecord["type"], ReadonlySet<string>>> = {
  implementation_owner: new Set([
    "calls",
    "contains",
    "defines_endpoint",
    "defines_route",
    "imports",
    "re_exports",
    REGISTERED_CALLBACK_PREDICATE,
    DOCUMENT_IDENTITY_PREDICATE,
    CONFIGURATION_IDENTITY_PREDICATE,
    SOURCE_IDENTITY_PREDICATE,
  ]),
  supporting_context: new Set([
    "calls",
    "configures",
    "contains",
    "defines_endpoint",
    "defines_route",
    "exports",
    "imports",
    "re_exports",
    "renders",
    "tests",
  ]),
  behavior: new Set(["calls", "defines_endpoint", "defines_route", "renders"]),
  data_flow: new Set(["calls", "imports", "re_exports"]),
  route_flow: new Set([
    "calls",
    "defines_endpoint",
    "defines_route",
    "imports",
    "re_exports",
  ]),
  state_flow: new Set(["calls", "imports", "re_exports"]),
  configuration: new Set(["configuration", "configures"]),
  test_coverage: new Set(["tests"]),
  absence: new Set(),
  risk: new Set(["calls", "configuration", "configures", "imports", "re_exports"]),
  custom: new Set(),
};

const OWNER_LINK_PREDICATES = new Set(["calls", "imports", "re_exports"]);
const OWNER_ORIGIN_PREDICATES = new Set(["calls", "defines_endpoint", "defines_route"]);
const OWNER_ENTITY_KINDS = new Set([
  "class",
  "component",
  "function",
  "module",
  "symbol",
]);

export interface ImplementationOwnerProof {
  candidate: RepositoryEntity;
  factIds: FactRecord["id"][];
  basis: "explicit_path" | "explicit_symbol" | "relationship_chain" | "document_identity" | "configuration_identity" | "source_identity";
}

export interface FactClaimEligibilityDecision {
  eligible: boolean;
  reason:
    | "eligible"
    | "inactive_fact"
    | "operation_purpose_mismatch"
    | "requirement_mismatch"
    | "claim_semantic_mismatch"
    | "owner_proof_missing";
  supportingFactIds: FactRecord["id"][];
}

export interface FactClaimEligibilityBatchDecision {
  factId: FactRecord["id"];
  decision: FactClaimEligibilityDecision;
}

export interface FactClaimEligibilityDiagnostics
extends StrictRelationshipAdjacencyDiagnostics {
  ownerProofDerivationStarted?(): void;
  relationshipChainBuildStarted?(): void;
}

interface FactClaimEligibilityContext {
  claim: ClaimRecord;
  hypothesis: InvestigationHypothesis;
  operation: InvestigationOperation;
  operationRecords: readonly InvestigationOperationRecord[];
  facts: readonly FactRecord[];
  snapshot: RepositorySnapshot;
  request?: InvestigationRequest;
}

function factEntities(fact: FactRecord): RepositoryEntity[] {
  return fact.kind === "relation" ? [fact.subject, fact.object] : [fact.subject];
}

function namesFor(entity: RepositoryEntity): Set<string> {
  const values = [entity.displayName, entity.canonicalName]
    .filter((value): value is string => typeof value === "string")
    .flatMap((value) => [value, value.split("#").at(-1) ?? value]);
  return new Set(values);
}


function operationServesHypothesis(
  operation: InvestigationOperation,
  hypothesis: InvestigationHypothesis,
): boolean {
  return operation.hypothesisIds.includes(hypothesis.id);
}

function factWasGroundedForHypothesis(input: {
  fact: FactRecord;
  hypothesis: InvestigationHypothesis;
  operation: InvestigationOperation;
  operationRecords: readonly InvestigationOperationRecord[];
}): boolean {
  const operationId = input.fact.provenance.operationId;
  if (operationId === input.operation.id) {
    return operationServesHypothesis(input.operation, input.hypothesis);
  }
  const record = input.operationRecords.find(
    (candidate) => candidate.operation.id === operationId && candidate.status === "completed",
  );
  return record !== undefined && operationServesHypothesis(record.operation, input.hypothesis);
}

function requirementAllowsFact(
  fact: FactRecord,
  hypothesis: InvestigationHypothesis,
): boolean {
  return hypothesis.requiredEvidence.some((requirement) => {
    const predicateAllowed =
      requirement.acceptedFactPredicates === undefined ||
      requirement.acceptedFactPredicates.includes(fact.predicate);
    const entityKindAllowed =
      requirement.acceptedEntityKinds === undefined ||
      factEntities(fact).some((entity) => requirement.acceptedEntityKinds!.includes(entity.kind));
    return predicateAllowed && entityKindAllowed;
  });
}

function explicitPathProof(input: {
  candidateFact: Extract<FactRecord, { kind: "relation" }>;
  request?: InvestigationRequest;
  snapshot: RepositorySnapshot;
}): ImplementationOwnerProof | undefined {
  if (!input.request || input.candidateFact.source.kind !== "source_span") return undefined;
  const sourcePath = input.candidateFact.source.path;
  const target = input.request.explicitTargets.find(
    (candidate): candidate is Extract<
      InvestigationRequest["explicitTargets"][number],
      { kind: "path" }
    > =>
      candidate.kind === "path" &&
      candidate.path === sourcePath &&
      !pathMatchesNegativeConstraints(candidate.path, input.request!.negativeConstraints),
  );
  if (!target) return undefined;
  const file = input.snapshot.files.find(
    (candidate) => candidate.normalizedPath === target.path,
  );
  if (!file || input.candidateFact.object.fileId !== file.id) return undefined;
  return {
    candidate: input.candidateFact.object,
    factIds: [input.candidateFact.id],
    basis: "explicit_path",
  };
}

export function isFileBackedOwnerDefinitionFact(
  fact: FactRecord,
  snapshot: RepositorySnapshot,
): fact is Extract<FactRecord, { kind: "relation" }> {
  return isFileBackedDefinitionFact({
    fact,
    snapshot,
    predicate: "contains",
  });
}

function explicitSymbolProof(input: {
  candidateFact: Extract<FactRecord, { kind: "relation" }>;
  request?: InvestigationRequest;
  snapshot: RepositorySnapshot;
}): ImplementationOwnerProof | undefined {
  if (!input.request || input.candidateFact.source.kind !== "source_span") return undefined;
  const file = input.snapshot.files.find(
    (candidate) => candidate.id === input.candidateFact.object.fileId,
  );
  if (!file || file.normalizedPath !== input.candidateFact.source.path) return undefined;
  const names = namesFor(input.candidateFact.object);
  const exact = input.request.explicitTargets.some(
    (candidate) => candidate.kind === "symbol" && names.has(candidate.symbol),
  );
  return exact
    ? {
        candidate: input.candidateFact.object,
        factIds: [input.candidateFact.id],
        basis: "explicit_symbol",
      }
    : undefined;
}

export function deriveImplementationOwnerProofs(
  input: FactClaimEligibilityContext,
  checkpoint?: () => void,
  diagnostics?: FactClaimEligibilityDiagnostics,
): ImplementationOwnerProof[] {
  diagnostics?.ownerProofDerivationStarted?.();
  checkpoint?.();
  if (
    input.claim.type !== "implementation_owner" ||
    input.hypothesis.claimId !== input.claim.id ||
    !operationServesHypothesis(input.operation, input.hypothesis)
  ) {
    return [];
  }
  const groundedFacts = input.facts.filter(
    (fact) =>
      fact.status === "active" &&
      fact.snapshotId === input.snapshot.id &&
      factWasGroundedForHypothesis({
        fact,
        hypothesis: input.hypothesis,
        operation: input.operation,
        operationRecords: input.operationRecords,
      }),
  );
  const documentProofs = new Map<RepositoryEntity["id"], ImplementationOwnerProof>();
  for (const fact of groundedFacts) {
    checkpoint?.();
    if (!input.request || !isExactDocumentIdentityFact({
      fact,
      snapshot: input.snapshot,
      context: {
        normalizedTask: input.request.task.normalizedTask,
        explicitTargets: input.request.explicitTargets,
        negativeConstraints: input.request.negativeConstraints,
      },
    })) continue;
    const existing = documentProofs.get(fact.subject.id);
    documentProofs.set(fact.subject.id, {
      candidate: fact.subject,
      factIds: sortedUnique([...(existing?.factIds ?? []), fact.id]),
      basis: "document_identity",
    });
  }
  const configurationProofs = new Map<RepositoryEntity["id"], ImplementationOwnerProof>();
  for (const fact of groundedFacts) {
    checkpoint?.();
    if (!input.request || !isExactConfigurationIdentityFact({
      fact,
      snapshot: input.snapshot,
      context: {
        normalizedTask: input.request.task.normalizedTask,
        explicitTargets: input.request.explicitTargets,
        negativeConstraints: input.request.negativeConstraints,
      },
    })) continue;
    const existing = configurationProofs.get(fact.subject.id);
    configurationProofs.set(fact.subject.id, {
      candidate: fact.subject,
      factIds: sortedUnique([...(existing?.factIds ?? []), fact.id]),
      basis: "configuration_identity",
    });
  }
  const exactSourceTargetFiles = input.request
    ? input.snapshot.files.filter((file) => isExactExplicitSourceTarget({
        context: {
          normalizedTask: input.request!.task.normalizedTask,
          explicitTargets: input.request!.explicitTargets,
          negativeConstraints: input.request!.negativeConstraints,
        },
        file,
      }))
    : [];
  const sourceTargetFileId = exactSourceTargetFiles.find((file) =>
    deterministicSourcePathOwnerHypothesisId({
      snapshotId: input.snapshot.id,
      fileId: file.id,
    }) === input.hypothesis.id)?.id;
  const sourceProofs = new Map<RepositoryEntity["id"], ImplementationOwnerProof>();
  for (const fact of groundedFacts) {
    checkpoint?.();
    if (
      !input.request ||
      sourceTargetFileId === undefined ||
      fact.subject.fileId !== sourceTargetFileId ||
      !requirementAllowsFact(fact, input.hypothesis) ||
      !isExactSourceIdentityFact({
        fact,
        snapshot: input.snapshot,
        context: {
          normalizedTask: input.request.task.normalizedTask,
          explicitTargets: input.request.explicitTargets,
          negativeConstraints: input.request.negativeConstraints,
        },
      })
    ) continue;
    const existing = sourceProofs.get(fact.subject.id);
    sourceProofs.set(fact.subject.id, {
      candidate: fact.subject,
      factIds: sortedUnique([...(existing?.factIds ?? []), fact.id]),
      basis: "source_identity",
    });
  }
  const exactSourceTargetFileIds = new Set(exactSourceTargetFiles.map((file) => file.id));
  const sourceIdentityOwnerQuestion = sourceProofs.size > 0 ||
    input.hypothesis.requiredEvidence.some((requirement) =>
      requirement.acceptedFactPredicates?.includes(SOURCE_IDENTITY_PREDICATE));
  const candidates = groundedFacts.filter(
    (fact): fact is Extract<FactRecord, { kind: "relation" }> =>
      isFileBackedOwnerDefinitionFact(fact, input.snapshot) &&
      OWNER_ENTITY_KINDS.has(fact.object.kind),
  );
  const origins = groundedFacts.filter(
    (fact) => fact.kind === "relation" && OWNER_ORIGIN_PREDICATES.has(fact.predicate),
  );
  const relationshipFacts = groundedFacts.filter(
    (fact) =>
      fact.kind === "relation" &&
      (OWNER_LINK_PREDICATES.has(fact.predicate) ||
        isFileBackedOwnerDefinitionFact(fact, input.snapshot)),
  );
  const parserRoutesPresent = input.facts.some((fact) => fact.status === "active" &&
    fact.snapshotId === input.snapshot.id && isParserRouteRegistration(fact));
  const registeredOwner = parserRoutesPresent && input.request ? deriveAuthenticatedRouteOwner({
    task: input.request.task.normalizedTask,
    snapshot: input.snapshot,
    negativeConstraints: input.request.negativeConstraints,
    allFacts: input.facts,
    groundedFacts,
    operationRecords: input.operationRecords.filter((record) => operationServesHypothesis(record.operation, input.hypothesis)),
    currentOperation: input.operation,
  }) : undefined;
  const proofs: ImplementationOwnerProof[] = [
    ...documentProofs.values(),
    ...configurationProofs.values(),
    ...sourceProofs.values(),
  ];
  let prepared: PreparedStrictRelationshipAdjacency | undefined;
  for (const candidateFact of candidates) {
    checkpoint?.();
    if (sourceIdentityOwnerQuestion) {
      continue;
    }
    const candidateFileId = candidateFact.object.fileId;
    const explicitSymbol = explicitSymbolProof({
      candidateFact,
      request: input.request,
      snapshot: input.snapshot,
    });
    if (explicitSymbol) {
      proofs.push(explicitSymbol);
      continue;
    }
    if (candidateFileId !== undefined && exactSourceTargetFileIds.has(candidateFileId)) {
      continue;
    }
    const explicitPath = explicitPathProof({
      candidateFact,
      request: input.request,
      snapshot: input.snapshot,
    });
    if (explicitPath) {
      proofs.push(explicitPath);
      continue;
    }
    if (parserRoutesPresent) {
      if (registeredOwner?.definition.id === candidateFact.id) {
        proofs.push({ candidate: candidateFact.object, factIds: registeredOwner.factIds, basis: "relationship_chain" });
      }
      continue;
    }
    diagnostics?.relationshipChainBuildStarted?.();
    prepared ??= prepareStrictRelationshipAdjacency(
      {
        origins,
        facts: relationshipFacts,
        snapshotId: input.snapshot.id,
      },
      checkpoint,
      diagnostics,
    );
    const chains = buildStrictBoundedRelationshipChainsFromPrepared(
      {
        prepared,
        candidateFact,
      },
      checkpoint,
      diagnostics,
    );
    if (chains.length !== 1) continue;
    const factIds = chains[0]!.map((fact) => fact.id);
    proofs.push({
      candidate: candidateFact.object,
      factIds,
      basis: "relationship_chain",
    });
  }
  return proofs.sort((left, right) => stableCompare(left.candidate.id, right.candidate.id));
}

function evaluateFactSpecificEligibility(
  fact: FactRecord,
  context: FactClaimEligibilityContext,
): FactClaimEligibilityDecision | undefined {
  if (fact.status !== "active") {
    return { eligible: false, reason: "inactive_fact", supportingFactIds: [] };
  }
  if (
    context.hypothesis.claimId !== context.claim.id ||
    !operationServesHypothesis(context.operation, context.hypothesis)
  ) {
    return { eligible: false, reason: "operation_purpose_mismatch", supportingFactIds: [] };
  }
  if (!requirementAllowsFact(fact, context.hypothesis)) {
    return { eligible: false, reason: "requirement_mismatch", supportingFactIds: [] };
  }
  if (!CLAIM_PREDICATES[context.claim.type].has(fact.predicate)) {
    return { eligible: false, reason: "claim_semantic_mismatch", supportingFactIds: [] };
  }
  if (context.claim.type === "implementation_owner") {
    return undefined;
  }
  return { eligible: true, reason: "eligible", supportingFactIds: [fact.id] };
}

export function evaluateFactClaimEligibilityBatch(
  input: FactClaimEligibilityContext & { factsToEvaluate: readonly FactRecord[] },
  checkpoint?: () => void,
  diagnostics?: FactClaimEligibilityDiagnostics,
): FactClaimEligibilityBatchDecision[] {
  const preliminary = input.factsToEvaluate.map((fact) => {
    checkpoint?.();
    return {
      factId: fact.id,
      decision: evaluateFactSpecificEligibility(fact, input),
    };
  });
  const ownerProofRequired = preliminary.some((entry) => entry.decision === undefined);
  const proofByFactId = new Map<FactRecord["id"], ImplementationOwnerProof>();
  if (ownerProofRequired) {
    const proofs = deriveImplementationOwnerProofs({
      claim: input.claim,
      hypothesis: input.hypothesis,
      operation: input.operation,
      operationRecords: input.operationRecords,
      facts: input.facts,
      snapshot: input.snapshot,
      request: input.request,
    }, checkpoint, diagnostics);
    for (const proof of proofs) {
      for (const factId of proof.factIds) {
        if (!proofByFactId.has(factId)) proofByFactId.set(factId, proof);
      }
    }
  }
  return preliminary.map((entry) => {
    if (entry.decision !== undefined) {
      return { factId: entry.factId, decision: entry.decision };
    }
    const proof = proofByFactId.get(entry.factId);
    return {
      factId: entry.factId,
      decision: proof
        ? { eligible: true, reason: "eligible", supportingFactIds: proof.factIds }
        : { eligible: false, reason: "owner_proof_missing", supportingFactIds: [] },
    };
  });
}

export function evaluateFactClaimEligibility(
  input: FactClaimEligibilityContext & { fact: FactRecord },
  checkpoint?: () => void,
): FactClaimEligibilityDecision {
  return evaluateFactClaimEligibilityBatch(
    {
      factsToEvaluate: [input.fact],
      claim: input.claim,
      hypothesis: input.hypothesis,
      operation: input.operation,
      operationRecords: input.operationRecords,
      facts: input.facts,
      snapshot: input.snapshot,
      request: input.request,
    },
    checkpoint,
  )[0]!.decision;
}
