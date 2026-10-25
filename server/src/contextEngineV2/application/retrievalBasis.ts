import { createHash } from "node:crypto";
import { types } from "node:util";
import { isSecretLikeSemanticLiteral } from "../domain/semanticLiteralSafety.js";
import { pathMatchesNegativeConstraints } from "../domain/negativeConstraintMatcher.js";
import { isSecretLikePath } from "../../selection/safetyPolicy.js";
import type { FileDescriptor, RepositorySnapshot } from "../contracts/repository.js";
import type { NegativeConstraint } from "../contracts/task.js";
import type {
  ProjectInventory, ProjectInventoryFile, ProjectInventorySemanticFacts,
} from "../../scanner/projectInventoryScanner.js";

// Pure data preparation only. No issuer authentication, source-byte admission,
// operations or execution authority. A future trusted caller must authenticate
// the current canonical/intent context before using these consistency checks.
export const RETRIEVAL_BASIS_VERSION = 1 as const;
// The outer suggestion DTO is unchanged. Metadata shape and admission semantics
// are separately versioned; old metadata digests cannot qualify this projection.
export const RETRIEVAL_METADATA_SCHEMA_VERSION = 2 as const;
export const RETRIEVAL_METADATA_ALGORITHM_VERSION = 2 as const;
export const RETRIEVAL_BASIS_LIMITS = Object.freeze({
  suggestions: 24, proposedSuggestions: 96, suggestionChars: 160,
  basisBytes: 32768, files: 800, fieldEntries: 1000, metadataValueChars: 2048,
  metadataValues: 65536, metadataTextBytes: 2097152, metadataBytes: 4194304,
  taskChars: 16000, clarifications: 32, answerChars: 4000, constraints: 32,
});

export type RetrievalSuggestionProvenance =
  | "user_literal" | "user_clarification" | "deterministic_understanding"
  | "model_inferred" | "snapshot_structure";
export type RetrievalSuggestionKind = "literal_term" | "action" | "role" | "concept" | "proposed_path";
export type RetrievalTransformation = "verbatim" | "provided_intent" | "snapshot_descriptor";

export interface RetrievalProducer {
  readonly id: "normalized_intent_data";
  readonly schemaVersion: 1;
  readonly algorithmVersion: 1;
}
export type RetrievalDescriptor = Readonly<Pick<FileDescriptor,
  "id" | "snapshotId" | "path" | "normalizedPath" | "extension" | "language" |
  "kind" | "sizeBytes" | "contentFingerprint" | "readable" | "generated" | "secretRisk">>;
export type RetrievalInventoryFile = Readonly<Pick<ProjectInventoryFile,
  "path" | "name" | "extension" | "kind" | "role" | "routePath" |
  "imports" | "exports" | "symbols" | "textHints">> & {
    readonly semanticFacts?: Omit<ProjectInventorySemanticFacts, "symbolSyntax">;
  };
export interface RetrievalBasisContext {
  readonly task: { readonly normalizedTask: string; readonly identity: string };
  // These are the current canonical issuer's digest and actual answer data.
  // The canonical clarification algorithm is NOT redefined here.
  readonly clarification: {
    readonly identity: string;
    readonly answers: readonly { readonly questionId: string; readonly answer: string }[];
  };
  readonly intent: { readonly identity: string; readonly producer: RetrievalProducer };
  readonly snapshot: Readonly<Pick<RepositorySnapshot, "id" | "projectId" | "rootFingerprint" | "source">> & {
    readonly files: readonly RetrievalDescriptor[];
    readonly truncation: Readonly<RepositorySnapshot["truncation"]>;
  };
  readonly inventory: Readonly<Pick<ProjectInventory, "totalFiles" | "scannedFiles" | "truncated">> & {
    readonly files: readonly RetrievalInventoryFile[];
  };
  readonly negativeConstraints: readonly NegativeConstraint[];
}
export interface RetrievalBasisIdentity {
  readonly taskIdentity: string;
  readonly clarificationIdentity: string;
  readonly clarificationContentIdentity: string;
  readonly intentIdentity: string;
  readonly producerIdentity: string;
  readonly snapshotId: string;
  readonly snapshotRootFingerprint: string;
  readonly retrievalMetadataIdentity: string;
  readonly negativeConstraintIdentity: string;
}
export interface RetrievalSuggestionInput {
  readonly kind: RetrievalSuggestionKind;
  readonly provenance: RetrievalSuggestionProvenance;
  readonly value: string;
  readonly parentIdentity: string;
  readonly transformation: RetrievalTransformation;
}
export interface RetrievalBasisInput {
  readonly schemaVersion: 1;
  readonly algorithmVersion: 1;
  readonly identity: RetrievalBasisIdentity;
  readonly suggestions?: readonly RetrievalSuggestionInput[];
}
export interface RetrievalSuggestion extends RetrievalSuggestionInput {
  readonly id: string;
  // Descriptor identity only, never a source span, read permit or owner claim.
  readonly file: Readonly<{
    fileId: string; snapshotId: string; canonicalFingerprint: string;
  }> | null;
}
export interface RetrievalBasis {
  readonly schemaVersion: 1;
  readonly algorithmVersion: 1;
  readonly identity: RetrievalBasisIdentity;
  readonly producer: RetrievalProducer;
  readonly suggestions: readonly RetrievalSuggestion[];
  readonly admission: Readonly<{
    inputCount: number; uniqueCount: number; duplicateCount: number;
    admittedCount: number; omittedCount: number; truncated: boolean;
    metadataSchemaVersion: typeof RETRIEVAL_METADATA_SCHEMA_VERSION;
    metadataAlgorithmVersion: typeof RETRIEVAL_METADATA_ALGORITHM_VERSION;
    metadataFileCount: number; metadataBytes: number;
  }>;
  readonly basisIdentity: string;
}
type ErrorCode = "invalid_data" | "unsupported_version" | "identity_mismatch" |
  "bounds_exceeded" | "unsafe_literal" | "invalid_path" | "restricted_path" |
  "semantic_constraint_unresolved";
export class RetrievalBasisError extends Error {
  constructor(readonly code: ErrorCode) { super(code); this.name = "RetrievalBasisError"; }
}
function fail(code: ErrorCode = "invalid_data"): never { throw new RetrievalBasisError(code); }
function hash(value: string): string {
  return "sha256:" + createHash("sha256").update(value, "utf8").digest("hex");
}
function compare(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }

// Reject accessors, proxies, custom prototypes, symbols and unknown fields before
// reading their values. Never call caller toJSON/valueOf/authorizer functions.
function record(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== "object" || types.isProxy(value) || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
  const allowed = new Set([...required, ...optional]);
  const keys = Reflect.ownKeys(value);
  if (keys.length > allowed.size) fail();
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || !allowed.has(key) || !descriptor ||
      !("value" in descriptor) || !descriptor.enumerable) fail();
  }
  for (const key of required) if (!Object.hasOwn(value, key)) fail();
  return value as Record<string, unknown>;
}
function array(value: unknown, maximum: number): unknown[] {
  if (!value || typeof value !== "object" || types.isProxy(value) || !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype) fail();
  if (value.length > maximum) fail("bounds_exceeded");
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1) fail();
  const result: unknown[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = Object.getOwnPropertyDescriptor(value, String(i));
    if (!item || !("value" in item) || !item.enumerable) fail();
    result.push(item.value);
  }
  return result;
}
function text(value: unknown, maximum: number, empty = false, multiline = false): string {
  if (typeof value !== "string") fail();
  if (value.length > maximum) fail("bounds_exceeded");
  // Preserve exact Unicode spelling; canonical task preparation does not apply
  // NFC/case folding, so this compiler must not silently rewrite it either.
  if ((!empty && !value) || value !== value.trim() ||
    (multiline ? /[\p{Cc}\p{Cf}]/u.test(value.replaceAll("\n", "")) : /[\p{Cc}\p{Cf}]/u.test(value)) ||
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) fail();
  if (isSecretLikeSemanticLiteral(value)) fail("unsafe_literal");
  return value;
}
// extractTranslationEntries trims its ends but preserves interior whitespace.
// Permit only LF, CRLF and horizontal TAB in addition to ordinary safe Unicode;
// bare CR, other controls/format characters and invalid surrogates still reject.
// The temporary control-character probe is not the value hashed or returned.
function translationValue(value: unknown): string {
  if (typeof value !== "string") fail();
  if (value.length > RETRIEVAL_BASIS_LIMITS.metadataValueChars) fail("bounds_exceeded");
  if (value !== value.trim() ||
    /[\p{Cc}\p{Cf}]/u.test(value.replace(/\r\n|\n|\t/gu, "")) ||
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) fail();
  if (isSecretLikeSemanticLiteral(value)) fail("unsafe_literal");
  return value;
}
function identifier(value: unknown): string {
  const result = text(value, 256);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(result)) fail();
  return result;
}
function digest(value: unknown): string {
  if (typeof value !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(value)) fail();
  return value;
}
function integer(value: unknown, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail();
  if (value > maximum) fail("bounds_exceeded");
  return value;
}
function boolean(value: unknown): boolean { if (typeof value !== "boolean") fail(); return value; }
function member<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== "string" || !choices.includes(value as T)) fail();
  return value as T;
}
function version(value: unknown): 1 { if (value !== 1) fail("unsupported_version"); return 1; }
function relativePath(value: unknown, maximum = 240, pattern = false): string {
  const raw = text(value, maximum);
  const normalized = raw.replaceAll("\\", "/").replace(/^\.\//u, "");
  // The shared production matcher expands each star to .*. Bound its work;
  // unsupported glob complexity is rejected, not given weaker semantics.
  if (pattern && (normalized.match(/\*/gu)?.length ?? 0) > 2) fail("bounds_exceeded");
  if (!normalized || normalized.startsWith("/") || /[:?"<>|]/u.test(normalized) ||
    (!pattern && normalized.includes("*")) ||
    normalized.split("/").some((part) => !part || part === "." || part === ".." ||
      part.trim() !== part || part.endsWith(".") ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))) fail("invalid_path");
  return normalized;
}
function producer(value: unknown): RetrievalProducer {
  const row = record(value, ["id", "schemaVersion", "algorithmVersion"]);
  if (row.id !== "normalized_intent_data") fail();
  return Object.freeze({ id: "normalized_intent_data", schemaVersion: version(row.schemaVersion),
    algorithmVersion: version(row.algorithmVersion) });
}

const SEMANTIC_STRINGS = [
  "declarations", "references", "assignments", "objectProperties", "typeFields",
  "stateSymbols", "translationKeys", "stringLiterals", "routePaths",
] as const satisfies readonly (keyof ProjectInventorySemanticFacts)[];
const REQUIRED_SEMANTIC = [
  "declarations", "references", "assignments", "objectProperties", "stateSymbols",
  "translationKeys", "translationEntries", "routePaths",
] as const;
const ROLES = [
  "app-entry", "page", "layout", "component", "ui-component", "api-route", "client-api",
  "server-entry", "service", "repository", "db-schema", "store", "types", "utility",
  "hook", "style", "config", "docs", "test", "asset", "data", "runtime", "unknown",
] as const satisfies readonly ProjectInventoryFile["role"][];
const INVENTORY_KINDS = ["source", "style", "asset", "config", "docs", "data", "test", "runtime", "unknown"] as const;
const FILE_KINDS = ["source", "test", "configuration", "documentation", "asset", "generated", "data", "unknown"] as const;
const LEGACY_TRUNCATION_REASONS = ["adapter_limit", "file_limit"] as const;

function metadataMeter() {
  let bytes = 0, values = 0;
  return (value: string): string => {
    bytes += Buffer.byteLength(JSON.stringify(value), "utf8");
    values += 1;
    if (bytes > RETRIEVAL_BASIS_LIMITS.metadataTextBytes ||
      values > RETRIEVAL_BASIS_LIMITS.metadataValues) fail("bounds_exceeded");
    return value;
  };
}
function semanticFacts(value: unknown, charge: (value: string) => string): Record<string, unknown> | null {
  if (value === undefined) return null;
  const row = record(value, REQUIRED_SEMANTIC, ["typeFields", "stringLiterals", "structuredEntries"]);
  const strings = (raw: unknown) => array(raw, RETRIEVAL_BASIS_LIMITS.fieldEntries)
    .map((item) => charge(text(item, RETRIEVAL_BASIS_LIMITS.metadataValueChars, true)));
  const pair = (raw: unknown, translation = false) => {
    const item = record(raw, ["key", "value"]);
    const key = charge(text(item.key, RETRIEVAL_BASIS_LIMITS.metadataValueChars, true));
    const result = charge(translation ? translationValue(item.value) :
      text(item.value, RETRIEVAL_BASIS_LIMITS.metadataValueChars, true));
    if (/^(?:api[_-]?key|token|access[_-]?token|auth[_-]?token|authorization|password|passwd|secret|client[_-]?secret|registry[_-]?token)$/iu.test(key) ||
      isSecretLikeSemanticLiteral(key + "=" + result)) fail("unsafe_literal");
    return { key, value: result };
  };
  const result: Record<string, unknown> = {};
  for (const key of SEMANTIC_STRINGS) result[key] = row[key] === undefined ? null : strings(row[key]);
  result.translationEntries = array(row.translationEntries, RETRIEVAL_BASIS_LIMITS.fieldEntries)
    .map((raw) => pair(raw, true));
  result.structuredEntries = row.structuredEntries === undefined ? null :
    array(row.structuredEntries, 160).map((raw) => ({
      values: array(record(raw, ["values"]).values, 128).map((value) => pair(value)),
    }));
  return result;
}

function metadata(snapshotValue: unknown, inventoryValue: unknown) {
  const charge = metadataMeter();
  const s = record(snapshotValue, ["id", "projectId", "rootFingerprint", "source", "files", "truncation"]);
  // This is consistency validation for the genuine legacy adapter profile,
  // not authentication of an issuer or proof of source-byte custody.
  const source = member(s.source, ["legacy_inventory_adapter"] as const);
  const snapshotId = identifier(s.id), projectId = identifier(s.projectId), rootFingerprint = identifier(s.rootFingerprint);
  const t = record(s.truncation, ["truncated", "reasons"], ["omittedPathCount"]);
  const truncated = boolean(t.truncated);
  const reasons = array(t.reasons, LEGACY_TRUNCATION_REASONS.length)
    .map((x) => member(x, LEGACY_TRUNCATION_REASONS));
  if (new Set(reasons).size !== reasons.length || truncated !== (reasons.length > 0)) fail();
  const descriptors = array(s.files, RETRIEVAL_BASIS_LIMITS.files).map((raw) => {
    const d = record(raw, ["id", "snapshotId", "path", "normalizedPath", "extension", "language",
      "kind", "sizeBytes", "contentFingerprint", "readable", "generated", "secretRisk"]);
    const path = relativePath(d.path), normalizedPath = relativePath(d.normalizedPath);
    if (path !== d.path || normalizedPath !== d.normalizedPath || path !== normalizedPath || d.snapshotId !== snapshotId) fail("identity_mismatch");
    return {
      id: identifier(d.id), snapshotId, path: charge(path), normalizedPath,
      extension: d.extension === null ? null : charge(text(d.extension, 32, true)),
      language: d.language === null ? null : charge(text(d.language, 64)),
      kind: member(d.kind, FILE_KINDS), sizeBytes: integer(d.sizeBytes),
      contentFingerprint: charge(identifier(d.contentFingerprint)), readable: boolean(d.readable),
      generated: boolean(d.generated), secretRisk: member(d.secretRisk, ["none", "possible", "known"] as const),
    };
  });
  const filesByPath = new Map(descriptors.map((d) => [d.path, d]));
  if (filesByPath.size !== descriptors.length ||
    new Set(descriptors.map((d) => d.id)).size !== descriptors.length ||
    new Set(descriptors.map((d) => d.path.toLowerCase())).size !== descriptors.length) fail("identity_mismatch");
  const i = record(inventoryValue, ["files", "totalFiles", "scannedFiles", "truncated"]);
  const inventoryPaths = new Set<string>();
  const files = array(i.files, RETRIEVAL_BASIS_LIMITS.files).map((raw) => {
    const f = record(raw, ["path", "name", "extension", "kind", "role", "imports", "exports", "symbols", "textHints"],
      ["routePath", "semanticFacts"]);
    const path = relativePath(f.path);
    if (path !== f.path || !filesByPath.has(path) || inventoryPaths.has(path)) fail("identity_mismatch");
    inventoryPaths.add(path);
    const name = charge(text(f.name, 240));
    const extension = charge(text(f.extension, 32, true));
    if (name !== path.split("/").at(-1) || extension !== (filesByPath.get(path)!.extension ?? "")) fail("identity_mismatch");
    const result = {
      path: charge(path), name, extension, kind: member(f.kind, INVENTORY_KINDS), role: member(f.role, ROLES),
      routePath: f.routePath === undefined ? null : charge(text(f.routePath, RETRIEVAL_BASIS_LIMITS.metadataValueChars, true)),
      imports: [] as string[], exports: [] as string[], symbols: [] as string[], textHints: [] as string[],
      semanticFacts: semanticFacts(f.semanticFacts, charge),
    };
    for (const key of ["imports", "exports", "symbols", "textHints"] as const) {
      result[key] = array(f[key], RETRIEVAL_BASIS_LIMITS.fieldEntries)
        .map((x) => charge(text(x, RETRIEVAL_BASIS_LIMITS.metadataValueChars, true)));
    }
    return result;
  });
  const totalFiles = integer(i.totalFiles), scannedFiles = integer(i.scannedFiles, RETRIEVAL_BASIS_LIMITS.files);
  const inventoryTruncated = boolean(i.truncated);
  if (files.length !== descriptors.length || scannedFiles !== files.length ||
    totalFiles < scannedFiles) fail("identity_mismatch");
  const omittedPathCount = totalFiles - scannedFiles;
  // The legacy adapter omits this property entirely when the count is zero.
  if (Object.hasOwn(t, "omittedPathCount") !== (omittedPathCount > 0) ||
    (omittedPathCount > 0 && integer(t.omittedPathCount) !== omittedPathCount)) fail("identity_mismatch");
  // Preserve both coverage observations: scanner file-cap truncation is not
  // equivalent to canonical adapter omissions. The adapter sorts these reasons.
  const expectedReasons = [
    ...(omittedPathCount > 0 ? ["adapter_limit"] : []),
    ...(inventoryTruncated ? ["file_limit"] : []),
  ];
  if (JSON.stringify(reasons) !== JSON.stringify(expectedReasons)) fail("identity_mismatch");
  // Fixed key order, no caller object/stringifier; array order is significant:
  // search consumes bounded prefixes, so sorting their contents would lose data.
  const serialized = JSON.stringify({
    schemaVersion: RETRIEVAL_METADATA_SCHEMA_VERSION, algorithmVersion: RETRIEVAL_METADATA_ALGORITHM_VERSION,
    source, snapshotId, projectId, rootFingerprint,
    truncation: { truncated, reasons, omittedPathCount: omittedPathCount > 0 ? omittedPathCount : null },
    descriptors, inventory: { totalFiles, scannedFiles, truncated: inventoryTruncated, files },
  });
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > RETRIEVAL_BASIS_LIMITS.metadataBytes) fail("bounds_exceeded");
  return { identity: hash(serialized), bytes, filesByPath, snapshotId, rootFingerprint };
}

function prepareContext(raw: RetrievalBasisContext) {
  const c = record(raw, ["task", "clarification", "intent", "snapshot", "inventory", "negativeConstraints"]);
  const t = record(c.task, ["normalizedTask", "identity"]);
  const normalizedTask = text(t.normalizedTask, RETRIEVAL_BASIS_LIMITS.taskChars, false, true);
  const taskIdentity = digest(t.identity);
  if (taskIdentity !== hash(normalizedTask)) fail("identity_mismatch");
  const q = record(c.clarification, ["identity", "answers"]);
  const clarificationIdentity = digest(q.identity);
  const answers = array(q.answers, RETRIEVAL_BASIS_LIMITS.clarifications).map((raw) => {
    const a = record(raw, ["questionId", "answer"]);
    return { questionId: identifier(a.questionId), answer: text(a.answer, RETRIEVAL_BASIS_LIMITS.answerChars, false, true) };
  }).sort((a, b) => compare(a.questionId, b.questionId));
  if (new Set(answers.map((a) => a.questionId)).size !== answers.length) fail();
  const intent = record(c.intent, ["identity", "producer"]);
  const admittedProducer = producer(intent.producer), intentIdentity = digest(intent.identity);
  const constraints: NegativeConstraint[] = array(c.negativeConstraints, RETRIEVAL_BASIS_LIMITS.constraints).map((raw) => {
    const n = record(raw, ["kind"], ["pattern", "description"]);
    if (n.kind === "path") {
      if (n.description !== undefined || n.pattern === undefined) fail();
      const pattern = relativePath(n.pattern, 240, true);
      if (pattern !== n.pattern) fail("invalid_path");
      return { kind: "path", pattern };
    }
    if (n.kind !== "semantic" || n.pattern !== undefined || n.description === undefined) fail();
    return { kind: "semantic", description: text(n.description, 300) };
  });
  const m = metadata(c.snapshot, c.inventory);
  const identity: RetrievalBasisIdentity = Object.freeze({
    taskIdentity, clarificationIdentity, clarificationContentIdentity: hash(JSON.stringify(answers)),
    intentIdentity, producerIdentity: hash(JSON.stringify(admittedProducer)), snapshotId: m.snapshotId,
    snapshotRootFingerprint: m.rootFingerprint, retrievalMetadataIdentity: m.identity,
    negativeConstraintIdentity: hash(JSON.stringify(constraints)),
  });
  return { identity, producer: admittedProducer, normalizedTask, answers, constraints, metadata: m };
}

/** Diagnostic identity only; callers cannot turn this digest into authority. */
export function describeRetrievalBasisIdentity(context: RetrievalBasisContext): RetrievalBasisIdentity {
  return prepareContext(context).identity;
}

const IDENTITY_KEYS = [
  "taskIdentity", "clarificationIdentity", "clarificationContentIdentity", "intentIdentity",
  "producerIdentity", "snapshotId", "snapshotRootFingerprint", "retrievalMetadataIdentity", "negativeConstraintIdentity",
] as const;

/** Compile supplied suggestions only: no term classification or inference. */
export function compileRetrievalBasis(raw: unknown, context: RetrievalBasisContext): RetrievalBasis {
  const current = prepareContext(context);
  const input = record(raw, ["schemaVersion", "algorithmVersion", "identity"], ["suggestions"]);
  version(input.schemaVersion); version(input.algorithmVersion);
  const identity = record(input.identity, IDENTITY_KEYS);
  for (const key of IDENTITY_KEYS) if (identity[key] !== current.identity[key]) fail("identity_mismatch");
  const proposed = input.suggestions === undefined ? [] :
    array(input.suggestions, RETRIEVAL_BASIS_LIMITS.proposedSuggestions);
  const unique = new Map<string, RetrievalSuggestion>();
  const binding = hash(JSON.stringify(current.identity));
  for (const rawSuggestion of proposed) {
    const s = record(rawSuggestion, ["kind", "provenance", "value", "parentIdentity", "transformation"]);
    const kind = member(s.kind, ["literal_term", "action", "role", "concept", "proposed_path"] as const);
    const provenance = member(s.provenance, ["user_literal", "user_clarification", "deterministic_understanding", "model_inferred", "snapshot_structure"] as const);
    const original = text(s.value, RETRIEVAL_BASIS_LIMITS.suggestionChars);
    const parentIdentity = digest(s.parentIdentity);
    const transformation = member(s.transformation, ["verbatim", "provided_intent", "snapshot_descriptor"] as const);
    if (provenance === "user_literal") {
      if (parentIdentity !== current.identity.taskIdentity || transformation !== "verbatim" ||
        !current.normalizedTask.includes(original)) fail("identity_mismatch");
    } else if (provenance === "user_clarification") {
      if (parentIdentity !== current.identity.clarificationIdentity || transformation !== "verbatim" ||
        !current.answers.some((a) => a.answer.includes(original))) fail("identity_mismatch");
    } else if (provenance === "snapshot_structure") {
      if (kind !== "proposed_path" || parentIdentity !== current.identity.retrievalMetadataIdentity ||
        transformation !== "snapshot_descriptor") fail("identity_mismatch");
    } else if (parentIdentity !== current.identity.intentIdentity || transformation !== "provided_intent") {
      fail("identity_mismatch");
    }
    const value = kind === "proposed_path" ? relativePath(original, RETRIEVAL_BASIS_LIMITS.suggestionChars) : original;
    let file: RetrievalSuggestion["file"] = null;
    if (kind === "proposed_path") {
      const descriptor = current.metadata.filesByPath.get(value);
      if (!descriptor) fail("identity_mismatch");
      if (!descriptor.readable || descriptor.generated || descriptor.secretRisk !== "none" ||
        isSecretLikePath(value) || pathMatchesNegativeConstraints(value, current.constraints)) fail("restricted_path");
      // No semantic-scope resolver is implemented in this milestone.
      if (current.constraints.some((n) => n.kind === "semantic")) fail("semantic_constraint_unresolved");
      file = Object.freeze({ fileId: descriptor.id, snapshotId: descriptor.snapshotId,
        canonicalFingerprint: descriptor.contentFingerprint });
    } else if (isSecretLikePath(value)) fail("unsafe_literal");
    const item = { kind, provenance, value, parentIdentity, transformation, file };
    // Include provenance and parent in the key: origins are never collapsed.
    const key = JSON.stringify(item);
    if (!unique.has(key)) unique.set(key, Object.freeze({ id: hash(JSON.stringify({ binding, item })), ...item }));
  }
  // Validate ALL proposals, including those outside the retained prefix.
  const ordered = [...unique.entries()].sort(([a], [b]) => compare(a, b)).map(([, value]) => value);
  const suggestions = Object.freeze(ordered.slice(0, RETRIEVAL_BASIS_LIMITS.suggestions));
  const data = {
    schemaVersion: 1 as const, algorithmVersion: 1 as const, identity: current.identity,
    producer: current.producer, suggestions,
    admission: Object.freeze({
      inputCount: proposed.length, uniqueCount: ordered.length, duplicateCount: proposed.length - ordered.length,
      admittedCount: suggestions.length, omittedCount: ordered.length - suggestions.length,
      truncated: ordered.length > suggestions.length, metadataSchemaVersion: RETRIEVAL_METADATA_SCHEMA_VERSION,
      metadataAlgorithmVersion: RETRIEVAL_METADATA_ALGORITHM_VERSION, metadataFileCount: current.metadata.filesByPath.size,
      metadataBytes: current.metadata.bytes,
    }),
  };
  const result: RetrievalBasis = Object.freeze({ ...data, basisIdentity: hash(JSON.stringify(data)) });
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > RETRIEVAL_BASIS_LIMITS.basisBytes) fail("bounds_exceeded");
  return result;
}

