import type {
  FactRecord,
  InvestigationOperation,
  InvestigationOperationRecord,
  NegativeConstraint,
  RepositoryRelation,
  RepositorySnapshot,
} from "../contracts/index.js";
import { isSecretLikePath } from "../../selection/safetyPolicy.js";
import { sameDomainRecord } from "../domain/investigationDomainSupport.js";
import { resolveExplicitRelativeImport } from "./deterministicInvestigationPlanner.js";
import { isFileBackedDefinitionFact } from "./entityRolePolicy.js";
import { pathMatchesNegativeConstraints } from "./negativeConstraintMatcher.js";
import { isCallbackBinding, isCallbackRegistration, isNamedRuntimeExport, isParserRouteRegistration, matchesNamedRuntimeExport, namesRequestedRoute } from "./routeCallbackEvidence.js";

export interface AuthenticatedRouteOwner {
  definition: RepositoryRelation;
  factIds: FactRecord["id"][];
}

interface RouteOwnerEvidence {
  snapshot: RepositorySnapshot;
  negativeConstraints: readonly NegativeConstraint[];
  allFacts: readonly FactRecord[];
  groundedFacts: readonly FactRecord[];
  operationRecords: readonly InvestigationOperationRecord[];
  currentOperation?: InvestigationOperation;
}

export function deriveAuthenticatedRouteOwner(
  input: RouteOwnerEvidence & { task: string },
): AuthenticatedRouteOwner | undefined {
  const matching = input.allFacts.filter(isParserRouteRegistration).filter((fact) =>
    fact.status === "active" && fact.snapshotId === input.snapshot.id && namesRequestedRoute(fact, input.task));
  return matching.length === 1 ? resolveRouteOwner(input, matching[0]!) : undefined;
}

// Projection revalidates an exact registration from a confirmed finding. The
// final selection verifier still resolves the owner's route from the task.
export function revalidateRegisteredRouteOwner(
  input: Omit<RouteOwnerEvidence, "currentOperation"> & { registration: FactRecord },
): AuthenticatedRouteOwner | undefined {
  const { registration, snapshot } = input;
  if (!isParserRouteRegistration(registration)) return undefined;
  const { routePath, method } = registration.object.attributes ?? {};
  if (typeof routePath !== "string" || typeof method !== "string") return undefined;
  const matching = input.allFacts.filter(isParserRouteRegistration).filter((fact) =>
    fact.status === "active" && fact.snapshotId === snapshot.id &&
    fact.object.attributes?.routePath === routePath && fact.object.attributes?.method === method);
  if (matching.length !== 1 || !sameDomainRecord(matching[0], registration)) return undefined;
  return resolveRouteOwner(input, registration);
}

/** Generic graph adjacency is never used to choose a handler, import or export. */
function resolveRouteOwner(input: RouteOwnerEvidence, route: RepositoryRelation): AuthenticatedRouteOwner | undefined {
  const { snapshot, negativeConstraints, operationRecords, currentOperation } = input;
  const facts = input.groundedFacts.filter((fact): fact is RepositoryRelation => {
    if (fact.kind !== "relation" || fact.status !== "active" || fact.strength !== "exact" ||
        fact.snapshotId !== snapshot.id || fact.source.kind !== "source_span" ||
        fact.source.snapshotId !== snapshot.id || fact.provenance.method !== "compiler_api" ||
        fact.provenance.extractorId !== "typescript-javascript-fact-extractor") return false;
    const source = fact.source;
    const file = snapshot.files.find((entry) => entry.id === source.fileId);
    if (!file || file.snapshotId !== snapshot.id || file.normalizedPath !== source.path ||
        file.contentFingerprint !== source.contentFingerprint || !file.readable || file.generated ||
        file.secretRisk !== "none" || isSecretLikePath(source.path) ||
        pathMatchesNegativeConstraints(source.path, negativeConstraints)) return false;
    if (currentOperation?.type === "parse_file" && currentOperation.id === fact.provenance.operationId) {
      return currentOperation.path === source.path;
    }
    return operationRecords.some((record) => record.status === "completed" && record.operation.type === "parse_file" &&
      record.operation.id === fact.provenance.operationId && record.operation.path === source.path &&
      record.producedFactIds.includes(fact.id));
  });
  if (!facts.includes(route) && !facts.some((fact) => sameDomainRecord(fact, route))) return undefined;
  const callbacks = facts.filter((fact) => isCallbackRegistration(route, fact));
  if (callbacks.length !== 1) return undefined;
  const callback = callbacks[0]!;
  const binding = facts.find((fact) => isCallbackBinding(callback, fact) && sameDomainRecord(route.subject, fact.subject));
  if (!binding) return undefined;
  const factIds = [route.id, callback.id, binding.id];
  if (binding.predicate === "contains") {
    return isFileBackedDefinitionFact({ fact: binding, snapshot, predicate: "contains" })
      ? { definition: binding, factIds } : undefined;
  }
  let link = binding;
  const visited = new Set<string>();
  while (visited.size < 12) {
    const { moduleSpecifier, importedName, typeOnly } = link.object.attributes ?? {};
    if (typeof moduleSpecifier !== "string" || typeof importedName !== "string" ||
        ["default", "*", "<module>"].includes(importedName) || typeOnly !== false ||
        link.source.kind !== "source_span" || !operationRecords.some((record) =>
          record.status === "completed" && record.operation.type === "follow_relationship" &&
          record.operation.fromEntityId === link.subject.id && record.operation.maxHops === 1 &&
          record.operation.predicates.length === 1 && record.operation.predicates[0] === link.predicate)) return undefined;
    const target = resolveExplicitRelativeImport(link.source.path, moduleSpecifier, snapshot.files);
    if (!target || isSecretLikePath(target.normalizedPath) ||
        pathMatchesNegativeConstraints(target.normalizedPath, negativeConstraints)) return undefined;
    const key = `${target.id}\0${importedName}`;
    if (visited.has(key)) return undefined;
    visited.add(key);
    const targetFacts = facts.filter((fact) => fact.source.kind === "source_span" && fact.source.fileId === target.id);
    const definitions = targetFacts.filter((fact) => fact.object.kind === "function" &&
      fact.object.displayName === importedName && isFileBackedDefinitionFact({ fact, snapshot, predicate: "contains" }));
    const forwards = targetFacts.filter((fact) => fact.predicate === "re_exports" &&
      fact.object.attributes?.localName === importedName && fact.object.attributes.typeOnly === false);
    if (definitions.length + forwards.length !== 1) return undefined;
    if (definitions.length === 1) {
      const definition = definitions[0]!;
      const witnesses = targetFacts.filter(isNamedRuntimeExport).filter((proof) =>
        targetFacts.some((fact) => matchesNamedRuntimeExport(proof, definition, fact)));
      return witnesses.length === 1 ? { definition, factIds: [...factIds, definition.id, witnesses[0]!.id] } : undefined;
    }
    link = forwards[0]!;
    factIds.push(link.id);
  }
  return undefined;
}
