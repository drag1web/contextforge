import { createHash } from "node:crypto";
import path from "node:path";
import { types } from "node:util";
import type { TaskIntentAnalysis } from "../../ollama/taskIntentAnalyzer.js";
import { projectTaskIntentRetrieval } from "../../taskPacks/taskIntentRetrievalProjection.js";
import { isSecretLikeSemanticLiteral } from "../domain/semanticLiteralSafety.js";
import {
  compileRetrievalBasis, describeRetrievalBasisIdentity, RetrievalBasisError, RETRIEVAL_BASIS_LIMITS,
  type RetrievalBasis, type RetrievalBasisContext, type RetrievalInventoryFile, type RetrievalDescriptor,
} from "../application/retrievalBasis.js";

import { adaptLegacyInventoryToRepositorySnapshot } from "../adapters/legacyInventory/legacyInventorySnapshotAdapter.js";
import type {
  ExplicitTargetConstraint,
  NegativeConstraint,
} from "../contracts/index.js";
import type { ProjectInventory } from "../../scanner/projectInventoryScanner.js";
import type {
  ContextEngineShadowCanonicalInput,
  ContextEngineShadowExecutionBasis,
  CanonicalRetrievalBasisPreparation, RetrievalBasisNonactivationReason,
} from "./shadowTypes.js";
import {
  assertContextEngineShadowExecutionBasis,
  contextEngineShadowConfigurationFingerprint,
  normalizeContextEngineShadowExecutionBasis,
} from "./shadowExecutionBasis.js";

export interface ShadowStructuredTarget {
  kind: string;
  value: string;
  path?: string;
  name?: string;
  provenance?: string;
}

export interface PrepareContextEngineShadowInput {
  projectId: string;
  projectRoot: string;
  inventory: ProjectInventory;
  normalizedTask: string;
  clarificationBasis?: readonly { questionId: string; answer: string }[];
  structuredTargets: readonly ShadowStructuredTarget[];
  protectedScopes: readonly string[];
  executionBasis: ContextEngineShadowExecutionBasis;
  createdAt: string;
  /** Internal backend current instance only; never parsed from HTTP input. */
  retrievalIntent?: TaskIntentAnalysis;
}

const preparedCanonicalInputs = new WeakSet<object>();
// Existing canonical issuer ownership, not a reusable intent issuer registry.
// Keys and retained upstream references die with this request's canonical input.
const retrievalHandoffs = new WeakMap<object, {
  preparationInput: PrepareContextEngineShadowInput; intent: TaskIntentAnalysis; understanding: object;
  preparation: CanonicalRetrievalBasisPreparation; basis?: RetrievalBasis;
}>();

class RetrievalProfileUnsupported extends Error {
  constructor(readonly reason: RetrievalBasisNonactivationReason) { super(reason); }
}
function retrievalInvalid(): never { throw new Error("canonical_retrieval_input_invalid"); }
function dataObject(value: unknown): object {
  if (!value || typeof value !== "object" || types.isProxy(value) || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) retrievalInvalid();
  return value;
}
function dataField(value: object, name: string, optional = false): unknown {
  const d = Object.getOwnPropertyDescriptor(value, name);
  if (!d && optional) return undefined;
  if (!d || !("value" in d) || !d.enumerable) retrievalInvalid();
  return d.value;
}
function dataArray(value: unknown, maximum: number): unknown[] {
  if (!value || typeof value !== "object" || types.isProxy(value) || !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype) retrievalInvalid();
  if (value.length > maximum) throw new RetrievalProfileUnsupported("metadata_bounds");
  if (Reflect.ownKeys(value).length !== value.length + 1) retrievalInvalid();
  return Array.from({ length: value.length }, (_, i) => dataField(value, String(i)));
}
function metadataText(value: unknown, mode: "single" | "translation" | "canonical" = "single", maximum = 2048): string {
  if (typeof value !== "string") retrievalInvalid();
  if (value.length > maximum) throw new RetrievalProfileUnsupported("metadata_bounds");
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) retrievalInvalid();
  const probe = mode === "translation" ? value.replace(/\r\n|\n|\t/gu, "") :
    mode === "canonical" ? value.replaceAll("\n", "") : value;
  if (value !== value.trim() || /[\p{Cc}\p{Cf}]/u.test(probe)) {
    throw new RetrievalProfileUnsupported("metadata_text_profile");
  }
  if (isSecretLikeSemanticLiteral(value)) throw new RetrievalProfileUnsupported("metadata_sensitive");
  return value;
}
function projectRetrievalInventory(inventory: ProjectInventory): RetrievalBasisContext["inventory"] {
  const root = dataObject(inventory);
  // Stop the projection itself at the compiler's aggregate ceilings, rather
  // than traversing an entire oversized inventory before admission notices it.
  let values = 0, bytes = 0;
  const text = (raw: unknown, mode: "single" | "translation" = "single", maximum = 2048) => {
    const value = metadataText(raw, mode, maximum);
    values += 1; bytes += Buffer.byteLength(JSON.stringify(value), "utf8");
    if (values > RETRIEVAL_BASIS_LIMITS.metadataValues || bytes > RETRIEVAL_BASIS_LIMITS.metadataTextBytes) {
      throw new RetrievalProfileUnsupported("metadata_bounds");
    }
    return value;
  };
  const strings = (value: unknown) => dataArray(value, 1000).map((x) => text(x));
  const pair = (value: unknown, translation = false) => {
    const item = dataObject(value);
    if (Reflect.ownKeys(item).some((k) => k !== "key" && k !== "value")) retrievalInvalid();
    const key = text(dataField(item, "key"));
    const content = text(dataField(item, "value"), translation ? "translation" : "single");
    if (/^(?:api[_-]?key|token|access[_-]?token|auth[_-]?token|authorization|password|passwd|secret|client[_-]?secret|registry[_-]?token)$/iu.test(key) ||
      isSecretLikeSemanticLiteral(key + "=" + content)) throw new RetrievalProfileUnsupported("metadata_sensitive");
    return { key, value: content };
  };
  const semantic = (value: unknown): RetrievalInventoryFile["semanticFacts"] => {
    if (value === undefined) return undefined;
    const s = dataObject(value);
    const names = ["declarations", "references", "assignments", "objectProperties", "typeFields", "stateSymbols",
      "translationKeys", "translationEntries", "routePaths", "stringLiterals", "structuredEntries", "symbolSyntax"];
    if (Reflect.ownKeys(s).some((k) => typeof k !== "string" || !names.includes(k))) retrievalInvalid();
    const typeFields = dataField(s, "typeFields", true), literals = dataField(s, "stringLiterals", true);
    const entries = dataField(s, "structuredEntries", true);
    return {
      declarations: strings(dataField(s, "declarations")), references: strings(dataField(s, "references")),
      assignments: strings(dataField(s, "assignments")), objectProperties: strings(dataField(s, "objectProperties")),
      stateSymbols: strings(dataField(s, "stateSymbols")), translationKeys: strings(dataField(s, "translationKeys")),
      translationEntries: dataArray(dataField(s, "translationEntries"), 1000).map((x) => pair(x, true)),
      routePaths: strings(dataField(s, "routePaths")),
      ...(typeFields === undefined ? {} : { typeFields: strings(typeFields) }),
      ...(literals === undefined ? {} : { stringLiterals: strings(literals) }),
      ...(entries === undefined ? {} : { structuredEntries: dataArray(entries, 160).map((x) => {
        const entry = dataObject(x);
        if (Reflect.ownKeys(entry).some((k) => k !== "values")) retrievalInvalid();
        return { values: dataArray(dataField(entry, "values"), 128).map((v) => pair(v)) };
      }) }),
    };
  };
  const files = dataArray(dataField(root, "files"), RETRIEVAL_BASIS_LIMITS.files).map((raw) => {
    const f = dataObject(raw), path = text(dataField(f, "path"), "single", 240);
    // Genuine scanner paths already use '/'; do not silently rewrite another profile.
    if (path.includes("\\")) throw new RetrievalProfileUnsupported("relative_path_profile");
    const route = dataField(f, "routePath", true), facts = semantic(dataField(f, "semanticFacts", true));
    return { path, name: text(dataField(f, "name"), "single", 240),
      extension: text(dataField(f, "extension"), "single", 32),
      kind: dataField(f, "kind") as RetrievalInventoryFile["kind"], role: dataField(f, "role") as RetrievalInventoryFile["role"],
      imports: strings(dataField(f, "imports")), exports: strings(dataField(f, "exports")),
      symbols: strings(dataField(f, "symbols")), textHints: strings(dataField(f, "textHints")),
      ...(route === undefined ? {} : { routePath: text(route) }),
      ...(facts === undefined ? {} : { semanticFacts: facts }),
    };
  });
  // Counters/booleans/enums and descriptor association are validated by M1A;
  // inconsistent values are errors, not nonactivation reasons.
  return { files, totalFiles: dataField(root, "totalFiles") as number,
    scannedFiles: dataField(root, "scannedFiles") as number, truncated: dataField(root, "truncated") as boolean };
}
function prepareCanonicalRetrieval(canonical: ContextEngineShadowCanonicalInput, intent: TaskIntentAnalysis): {
  preparation: CanonicalRetrievalBasisPreparation; basis?: RetrievalBasis;
} {
  const projection = projectTaskIntentRetrieval(intent);
  const inactive = (reason: RetrievalBasisNonactivationReason) => ({ preparation: Object.freeze({ status: "not_activated" as const, reason }) });
  if (projection.status === "not_eligible") return inactive(projection.reason);
  let context: RetrievalBasisContext;
  let identity: ReturnType<typeof describeRetrievalBasisIdentity>;
  try {
    const snapshot = dataObject(canonical.snapshot), source = dataField(snapshot, "source");
    if (source !== "legacy_inventory_adapter") return inactive("snapshot_source_profile");
    const inventory = projectRetrievalInventory(canonical.inventory);
    const truncation = dataObject(dataField(snapshot, "truncation"));
    const descriptorKeys = ["id", "snapshotId", "path", "normalizedPath", "extension", "language", "kind",
      "sizeBytes", "contentFingerprint", "readable", "generated", "secretRisk"] as const;
    context = { task: { normalizedTask: metadataText(canonical.normalizedTask, "canonical", 16000), identity: canonical.taskFingerprint },
      clarification: { identity: canonical.clarificationFingerprint,
        answers: dataArray(canonical.clarificationBasis, RETRIEVAL_BASIS_LIMITS.clarifications).map((raw) => {
          const a = dataObject(raw);
          return { questionId: metadataText(dataField(a, "questionId"), "single", 256),
            answer: metadataText(dataField(a, "answer"), "canonical", 4000) };
        }) }, intent: { identity: projection.identity, producer: projection.producer },
      snapshot: { id: dataField(snapshot, "id") as RetrievalBasisContext["snapshot"]["id"],
        projectId: dataField(snapshot, "projectId") as string, rootFingerprint: dataField(snapshot, "rootFingerprint") as string, source,
        truncation: { truncated: dataField(truncation, "truncated") as boolean,
          reasons: dataArray(dataField(truncation, "reasons"), 5) as RetrievalBasisContext["snapshot"]["truncation"]["reasons"],
          ...(Object.hasOwn(truncation, "omittedPathCount") ? { omittedPathCount: dataField(truncation, "omittedPathCount") as number } : {}) },
        files: dataArray(dataField(snapshot, "files"), 800).map((raw) => {
          const descriptor = dataObject(raw);
          // Only the fixed DTO fields, never attributes or a caller stringifier.
          // The compiler validates every value; this cast supplies no authority.
          return Object.fromEntries(descriptorKeys.map((key) => [key, dataField(descriptor, key)])) as unknown as RetrievalDescriptor;
        }),
      }, inventory, negativeConstraints: dataArray(canonical.negativeConstraints, 32).map((raw) => {
        const n = dataObject(raw), kind = dataField(n, "kind");
        if (kind === "path") {
          if (Reflect.ownKeys(n).some((k) => k !== "kind" && k !== "pattern")) retrievalInvalid();
          return { kind: "path" as const, pattern: metadataText(dataField(n, "pattern"), "single", 240) };
        }
        if (kind === "semantic") {
          if (Reflect.ownKeys(n).some((k) => k !== "kind" && k !== "description")) retrievalInvalid();
          return { kind: "semantic" as const, description: metadataText(dataField(n, "description"), "single", 300) };
        }
        return retrievalInvalid();
      }) };
    // Eligibility only. These exact, documented profile exclusions precede any
    // basis. Every other compiler error propagates; no malformed-data fallback.
    identity = describeRetrievalBasisIdentity(context);
  } catch (error) {
    if (error instanceof RetrievalProfileUnsupported) return inactive(error.reason);
    if (error instanceof RetrievalBasisError && error.code === "bounds_exceeded") return inactive("preparation_bounds");
    if (error instanceof RetrievalBasisError && error.code === "invalid_path") return inactive("relative_path_profile");
    throw error;
  }
  // Compilation is outside the eligibility catch. Never strip a failed basis.
  const basis = compileRetrievalBasis({ schemaVersion: 1, algorithmVersion: 1, identity,
    suggestions: projection.suggestions }, context);
  return { basis, preparation: Object.freeze({ status: "prepared" as const, projectionSchemaVersion: 1 as const, projectionAlgorithmVersion: 1 as const,
    intentIdentity: projection.identity, inputCount: projection.inputCount, proposedCount: projection.proposedCount,
    omittedCount: projection.omittedCount, selectionPolicy: projection.selectionPolicy }) };
}

export function isPreparedContextEngineShadowInput(
  value: ContextEngineShadowCanonicalInput,
): boolean {
  return preparedCanonicalInputs.has(value);
}

function hash(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function normalizePath(value: string): string | null {
  const normalized = value.replace(/\\/gu, "/").replace(/^\.\//u, "").trim();
  if (
    !normalized ||
    normalized.startsWith("/") ||
    /^[a-z]:/iu.test(normalized) ||
    normalized.split("/").some((segment) => !segment || segment === "..")
  ) {
    return null;
  }
  return normalized;
}

function uniqueSorted<T>(values: readonly T[], key: (value: T) => string): T[] {
  return [...new Map(values.map((value) => [key(value), value])).values()]
    .sort((left, right) => key(left).localeCompare(key(right)));
}

export function deriveShadowExplicitTargets(
  targets: readonly ShadowStructuredTarget[],
): ExplicitTargetConstraint[] {
  const result: ExplicitTargetConstraint[] = [];
  for (const target of targets) {
    if (!target || !["user_confirmed", "inventory_exact"].includes(target.provenance ?? "")) {
      continue;
    }
    const targetPath = target.path === undefined ? null : normalizePath(target.path);
    if (targetPath) {
      result.push({ kind: "path", path: targetPath });
      continue;
    }
    if (
      ["symbol", "component", "entity", "service"].includes(target.kind) &&
      typeof (target.name ?? target.value) === "string" &&
      (target.name ?? target.value).trim()
    ) {
      result.push({ kind: "symbol", symbol: (target.name ?? target.value).trim() });
    }
  }
  return uniqueSorted(result, (target) =>
    target.kind === "path" ? `path:${target.path}` : `symbol:${target.symbol}`,
  );
}

export function deriveShadowNegativeConstraints(
  protectedScopes: readonly string[],
): NegativeConstraint[] {
  const constraints: NegativeConstraint[] = [];
  for (const scope of protectedScopes) {
    if (typeof scope !== "string" || !scope.trim()) continue;
    const normalized = normalizePath(scope);
    const pathLike = normalized && (/[/*?]/u.test(normalized) || /\.[a-z0-9]+$/iu.test(normalized));
    constraints.push(pathLike
      ? { kind: "path", pattern: normalized }
      : { kind: "semantic", description: scope.trim().slice(0, 300) });
  }
  return uniqueSorted(
    constraints,
    (constraint) =>
      constraint.kind === "path"
        ? `path:${constraint.pattern}`
        : `semantic:${constraint.description}`,
  );
}

function inventoryBasis(inventory: ProjectInventory): string {
  return JSON.stringify({
    totalFiles: inventory.totalFiles,
    scannedFiles: inventory.scannedFiles,
    truncated: inventory.truncated,
    files: inventory.files
      .map((file) => ({
        path: file.path.replace(/\\/gu, "/"),
        sizeBytes: file.sizeBytes,
        readable: file.canReadText,
        generated: file.isLikelyGenerated,
        kind: file.kind,
        imports: [...(file.imports ?? [])].sort(),
        exports: [...(file.exports ?? [])].sort(),
        symbols: [...(file.symbols ?? [])].sort(),
      }))
      .sort((left, right) => left.path.localeCompare(right.path)),
  });
}

export function prepareContextEngineShadowInput(
  input: PrepareContextEngineShadowInput,
): ContextEngineShadowCanonicalInput {
  if (types.isProxy(input) || Object.hasOwn(input, "retrievalBasis") || Object.hasOwn(input, "retrievalBasisPreparation")) retrievalInvalid();
  const retrievalRequested = Object.hasOwn(input, "retrievalIntent");
  const intent = retrievalRequested ? dataField(dataObject(input), "retrievalIntent") as TaskIntentAnalysis : undefined;
  if (retrievalRequested && !intent) retrievalInvalid();
  assertContextEngineShadowExecutionBasis(input.executionBasis);
  const executionBasis = normalizeContextEngineShadowExecutionBasis(input.executionBasis);
  if (
    typeof input.projectRoot !== "string" ||
    typeof input.inventory.rootPath !== "string" ||
    path.resolve(input.projectRoot) !== path.resolve(input.inventory.rootPath)
  ) {
    throw new Error("canonical_input_mismatch");
  }
  const normalizedTask = input.normalizedTask.replace(/\r\n/gu, "\n").trim();
  if (!normalizedTask || /## User Clarifications|User answer:|Question:/iu.test(normalizedTask)) {
    throw new Error("Canonical shadow task must be backend-owned semantic input.");
  }
  const explicitTargets = deriveShadowExplicitTargets(input.structuredTargets);
  const negativeConstraints = deriveShadowNegativeConstraints(input.protectedScopes);
  const clarificationBasis = [...(input.clarificationBasis ?? [])]
    .map((item) => ({ questionId: item.questionId.trim(), answer: item.answer.trim() }))
    .sort((left, right) => left.questionId.localeCompare(right.questionId));
  const projectKey = createHash("sha256").update(input.projectId, "utf8").digest("hex").slice(0, 24);
  const snapshot = adaptLegacyInventoryToRepositorySnapshot({
    inventory: input.inventory,
    projectId: input.projectId,
    rootUri: `repository://project/${projectKey}`,
    createdAt: input.createdAt,
    excludedPatterns: negativeConstraints
      .filter((constraint): constraint is Extract<NegativeConstraint, { kind: "path" }> => constraint.kind === "path")
      .map((constraint) => constraint.pattern),
  });
  const canonical = {
    projectId: input.projectId,
    projectRoot: input.projectRoot,
    inventory: input.inventory,
    normalizedTask,
    clarificationBasis: Object.freeze(clarificationBasis),
    explicitTargets: Object.freeze(explicitTargets) as unknown as ExplicitTargetConstraint[],
    negativeConstraints: Object.freeze(negativeConstraints) as unknown as NegativeConstraint[],
    snapshot,
    taskFingerprint: hash(normalizedTask),
    clarificationFingerprint: hash(JSON.stringify({
      clarificationBasis,
      explicitTargets,
      negativeConstraints,
    })),
    inventoryFingerprint: hash(inventoryBasis(input.inventory)),
    snapshotFingerprint: hash(snapshot.rootFingerprint),
    configurationFingerprint: contextEngineShadowConfigurationFingerprint(executionBasis),
    executionBasis,
  };
  const handoff = retrievalRequested ? prepareCanonicalRetrieval(canonical, intent!) : undefined;
  const prepared = Object.freeze({ ...canonical, ...(handoff ? {
    retrievalBasisPreparation: handoff.preparation,
    ...(handoff.basis ? { retrievalBasis: handoff.basis } : {}),
  } : {}) });
  preparedCanonicalInputs.add(prepared);
  if (handoff) retrievalHandoffs.set(prepared, { preparationInput: input, intent: intent!,
    understanding: dataField(dataObject(intent), "taskUnderstanding") as object,
    preparation: handoff.preparation, ...(handoff.basis ? { basis: handoff.basis } : {}) });
  return prepared;
}

function assertRetrievalHandoff(input: ContextEngineShadowCanonicalInput): void {
  const state = retrievalHandoffs.get(input);
  if (!state) {
    if (Object.hasOwn(input, "retrievalBasis") || Object.hasOwn(input, "retrievalBasisPreparation")) retrievalInvalid();
    return; // Original no-handoff equivalence semantics are unchanged.
  }
  if (!preparedCanonicalInputs.has(input) || input.retrievalBasis !== state.basis ||
    input.retrievalBasisPreparation !== state.preparation ||
    dataField(state.preparationInput, "retrievalIntent") !== state.intent ||
    dataField(dataObject(state.intent), "taskUnderstanding") !== state.understanding) retrievalInvalid();
  if (state.basis) {
    const upstream = dataObject(state.preparationInput), task = dataField(upstream, "normalizedTask");
    if (typeof task !== "string" || dataField(upstream, "inventory") !== input.inventory ||
      dataField(upstream, "projectId") !== input.projectId || dataField(upstream, "projectRoot") !== input.projectRoot ||
      hash(task.replace(/\r\n/gu, "\n").trim()) !== input.taskFingerprint) retrievalInvalid();
    const answers = dataArray(dataField(upstream, "clarificationBasis", true) ?? [], 32)
      .map((raw) => {
        const a = dataObject(raw), questionId = dataField(a, "questionId"), answer = dataField(a, "answer");
        if (typeof questionId !== "string" || typeof answer !== "string") retrievalInvalid();
        return { questionId: questionId.trim(), answer: answer.trim() };
      })
      .sort((a, b) => a.questionId.localeCompare(b.questionId));
    if (hash(JSON.stringify({ clarificationBasis: answers,
      explicitTargets: deriveShadowExplicitTargets(state.preparationInput.structuredTargets),
      negativeConstraints: deriveShadowNegativeConstraints(state.preparationInput.protectedScopes),
    })) !== input.clarificationFingerprint) retrievalInvalid();
  }
  const current = prepareCanonicalRetrieval(input, state.intent);
  if (JSON.stringify(current.preparation) !== JSON.stringify(state.preparation) ||
    JSON.stringify(current.basis) !== JSON.stringify(state.basis)) retrievalInvalid();
}

export function assertContextEngineShadowInputEquivalent(
  input: ContextEngineShadowCanonicalInput,
): void {
  if (types.isProxy(input)) retrievalInvalid();
  assertRetrievalHandoff(input);
  assertContextEngineShadowExecutionBasis(input.executionBasis);
  const taskFingerprint = hash(input.normalizedTask.replace(/\r\n/gu, "\n").trim());
  const clarificationFingerprint = hash(JSON.stringify({
    clarificationBasis: [...input.clarificationBasis].sort(
      (left, right) => left.questionId.localeCompare(right.questionId),
    ),
    explicitTargets: [...input.explicitTargets].sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right))),
    negativeConstraints: [...input.negativeConstraints].sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right))),
  }));
  const inventoryFingerprint = hash(inventoryBasis(input.inventory));
  const snapshotFingerprint = hash(input.snapshot.rootFingerprint);
  const configurationFingerprint = contextEngineShadowConfigurationFingerprint(input.executionBasis);
  const inventoryPaths = input.inventory.files.map((file) => file.path.replace(/\\/gu, "/")).sort();
  const snapshotPaths = input.snapshot.files.map((file) => file.normalizedPath).sort();
  const rebuiltSnapshot = adaptLegacyInventoryToRepositorySnapshot({
    inventory: input.inventory,
    projectId: input.projectId,
    rootUri: input.snapshot.rootUri,
    createdAt: input.snapshot.createdAt,
    excludedPatterns: input.negativeConstraints
      .filter((constraint): constraint is Extract<NegativeConstraint, { kind: "path" }> => constraint.kind === "path")
      .map((constraint) => constraint.pattern),
  });
  if (
    input.snapshot.projectId !== input.projectId ||
    typeof input.projectRoot !== "string" ||
    typeof input.inventory.rootPath !== "string" ||
    path.resolve(input.projectRoot) !== path.resolve(input.inventory.rootPath) ||
    taskFingerprint !== input.taskFingerprint ||
    clarificationFingerprint !== input.clarificationFingerprint ||
    inventoryFingerprint !== input.inventoryFingerprint ||
    snapshotFingerprint !== input.snapshotFingerprint ||
    configurationFingerprint !== input.configurationFingerprint ||
    JSON.stringify(inventoryPaths) !== JSON.stringify(snapshotPaths) ||
    rebuiltSnapshot.id !== input.snapshot.id ||
    rebuiltSnapshot.rootFingerprint !== input.snapshot.rootFingerprint ||
    JSON.stringify(rebuiltSnapshot.files) !== JSON.stringify(input.snapshot.files)
  ) {
    throw new Error("canonical_input_mismatch");
  }
}
