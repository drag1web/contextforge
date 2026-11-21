import type { FactRecord, RepositoryRelation } from "../contracts/index.js";
import { NAMED_RUNTIME_EXPORT_PREDICATE, REGISTERED_CALLBACK_PREDICATE, ROUTE_REGISTRATION_SYNTAX } from "../contracts/routeCallback.js";
import { sameDomainRecord } from "../domain/investigationDomainSupport.js";

type ParserRegistration = RepositoryRelation & {
  predicate: "defines_endpoint";
  attributes: RepositoryRelation["attributes"] & { syntax: typeof ROUTE_REGISTRATION_SYNTAX };
};

export function isParserRouteRegistration(fact: FactRecord): fact is ParserRegistration {
  return fact.kind === "relation" && fact.predicate === "defines_endpoint" &&
    fact.attributes.syntax === ROUTE_REGISTRATION_SYNTAX;
}

export function namesRequestedRoute(route: RepositoryRelation, task: string): boolean {
  const { routePath, method } = route.object.attributes ?? {};
  if (typeof routePath !== "string" || typeof method !== "string" ||
      !/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/iu.test(routePath)) return false;
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const boundary = "[\\p{L}\\p{N}_./-]";
  // A slash-prefixed path is case-sensitive. A descriptive route label may
  // differ in capitalization but must still name the entire route.
  const paths = [...task.matchAll(/(?<![\p{L}\p{N}_./-])\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*(?![\p{L}\p{N}_./-])/giu)];
  if (paths.some((entry) => entry[0] !== routePath)) return false;
  const match = paths[0] ?? new RegExp(`(?<!${boundary})${escape(routePath.slice(1))}(?!${boundary})`, "iu").exec(task);
  if (!match) return false;
  const nearbyMethod = /\b(get|post|put|patch|delete)\s+$/iu.exec(task.slice(0, match.index))?.[1];
  const methods = [...task.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\b/gu)].map((entry) => entry[1]);
  if (nearbyMethod) methods.push(nearbyMethod.toUpperCase());
  return methods.every((candidate) => candidate === method);
}

export function isRegisteredCallback(
  fact: FactRecord,
): fact is RepositoryRelation & { predicate: typeof REGISTERED_CALLBACK_PREDICATE } {
  return fact.kind === "relation" && fact.predicate === REGISTERED_CALLBACK_PREDICATE;
}

function sameParse(left: FactRecord, right: FactRecord): boolean {
  return left.status === "active" && left.strength === "exact" &&
    left.snapshotId === right.snapshotId &&
    left.provenance.extractorId === "typescript-javascript-fact-extractor" &&
    sameDomainRecord(left.provenance, right.provenance) && left.provenance.method === "compiler_api" &&
    left.source.kind === "source_span" && right.source.kind === "source_span" &&
    left.source.snapshotId === right.source.snapshotId && left.source.fileId === right.source.fileId &&
    left.source.path === right.source.path && left.source.contentFingerprint === right.source.contentFingerprint;
}

export function isCallbackRegistration(registration: FactRecord, callback: FactRecord): boolean {
  if (!isParserRouteRegistration(registration) || !isRegisteredCallback(callback) ||
      callback.attributes.registrationFactId !== registration.id ||
      registration.object.kind !== "endpoint" || !sameDomainRecord(registration.object, callback.subject) ||
      !sameParse(registration, callback) || !sameParse(callback, registration) ||
      callback.source.kind !== "source_span" || registration.source.kind !== "source_span") return false;
  const use = callback.source, route = registration.source;
  return (use.startLine > route.startLine ||
      (use.startLine === route.startLine && use.startColumn >= route.startColumn)) &&
    (use.endLine < route.endLine ||
      (use.endLine === route.endLine && use.endColumn <= route.endColumn));
}

export function isCallbackBinding(callback: FactRecord, binding: FactRecord): binding is RepositoryRelation {
  if (!isRegisteredCallback(callback) || binding.kind !== "relation" ||
      callback.attributes.bindingFactId !== binding.id || !sameDomainRecord(callback.object, binding.object) ||
      !sameParse(binding, callback)) return false;
  if (binding.predicate === "contains") {
    return binding.object.kind === "function" && binding.object.fileId === binding.subject.fileId &&
      binding.object.attributes?.declarationSyntax === "FunctionDeclaration";
  }
  const attrs = binding.object.attributes;
  return binding.predicate === "imports" && binding.object.fileId === undefined && attrs?.bindingKind === "named" &&
    attrs.typeOnly === false && typeof attrs.localName === "string" && typeof attrs.importedName === "string" &&
    typeof attrs.moduleSpecifier === "string" && (attrs.moduleSpecifier.startsWith("./") || attrs.moduleSpecifier.startsWith("../"));
}

export function isNamedRuntimeExport(
  fact: FactRecord,
): fact is RepositoryRelation & { predicate: typeof NAMED_RUNTIME_EXPORT_PREDICATE } {
  return fact.kind === "relation" && fact.predicate === NAMED_RUNTIME_EXPORT_PREDICATE;
}

export function matchesNamedRuntimeExport(proof: FactRecord, definition: FactRecord, exported: FactRecord): boolean {
  return isNamedRuntimeExport(proof) && definition.kind === "relation" && definition.predicate === "contains" &&
    exported.kind === "relation" && exported.predicate === "exports" &&
    proof.attributes.definitionFactId === definition.id && proof.attributes.exportFactId === exported.id &&
    proof.object.kind === "function" && proof.object.fileId !== undefined &&
    proof.object.attributes?.declarationSyntax === "FunctionDeclaration" &&
    sameParse(proof, definition) && sameParse(definition, proof) && sameParse(exported, proof) &&
    [definition, exported].every((fact) => sameDomainRecord(fact.subject, proof.subject) &&
      sameDomainRecord(fact.object, proof.object) && sameDomainRecord(fact.source, proof.source));
}
