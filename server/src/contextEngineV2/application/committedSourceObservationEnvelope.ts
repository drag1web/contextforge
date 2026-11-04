import { isProxy } from "node:util/types";
import { createHash } from "node:crypto";
import type { NumericDiscoveryCitation, NumericDiscoveryPreview } from "./numericDiscoveryPreview.js";
import type { CommittedSourceOrigin } from "../adapters/committedGit/committedGitSourceAdapter.js";
import { gitObjectOid, sourceSha256, validateRelativeSourcePath } from "../adapters/committedGit/committedGitObjects.js";

export const COMMITTED_OBSERVATION_MAX_BYTES = 65536;
export const OBSERVATION_WARNING = "SEARCH_PURPOSE_REFUSAL_ORIGIN_NOT_OBSERVED" as const;
export const OBSERVATION_STOP_REASONS: readonly string[] = Object.freeze([
  "sufficient_evidence", "clarification_required", "no_grounded_lead", "contradictory_evidence",
  "operation_budget_exhausted", "file_budget_exhausted", "byte_budget_exhausted", "time_budget_exhausted",
  "planner_round_budget_exhausted", "repository_snapshot_truncated", "repository_changed", "safety_blocked", "internal_error", "NOT_OBSERVED",
]);
export type ObservationUnavailableReason = "authorization_refused" | "source_refused" | "cancelled" | "expired" |
  "preview_unavailable" | "citation_invalid" | "invalid_output" | "internal_failure";
export interface DisplayCommittedOrigin {
  readonly projectId: string; readonly repositoryId: string;
  readonly commitOid: string; readonly treeOid: string; readonly blobOid: string;
  readonly path: string; readonly sourceBytes: number; readonly sourceSha256: string;
  readonly scope: "one_selected_committed_source_file"; readonly worktreeFreshness: "not_claimed";
}
export interface DisplayNumericObservation {
  readonly profile: "numeric_discovery_preview/1";
  readonly declaration: Readonly<{ identifier: string; parameterIdentifier: string; citation: NumericDiscoveryCitation }>;
  readonly branches: readonly Readonly<{ ordinal: number; comparator: "<"; threshold: string; output: string;
    condition: NumericDiscoveryCitation; thresholdCitation: NumericDiscoveryCitation; outputCitation: NumericDiscoveryCitation }>[];
  readonly otherwise: Readonly<{ output: string; outputCitation: NumericDiscoveryCitation }>;
  readonly relevance: Readonly<{ inputRoleTokens: readonly string[]; outputRoleTokens: readonly string[];
    contextIdentifiers: readonly string[]; context: readonly Readonly<{ predicate: string; citation: NumericDiscoveryCitation }>[]; valuesProvidedByTask: false }>;
  readonly inspection: Readonly<{ admittedFiles: 1; fullyParsedFiles: 1; scope: "one_admitted_source_file";
    uniqueness: "supported_matches_in_this_file_only"; wholeRepositoryCoverage: "not_established";
    otherImplementations: "not_excluded"; unsupportedSourceForms: "not_excluded" }>;
}
/** Serializable display data, never source access, native evidence or consent. */
export interface CommittedSourceObservationEnvelope {
  readonly profile: "committed_source_observation/1"; readonly requestId: string; readonly taskSha256: string;
  readonly status: "available" | "unavailable"; readonly reason: ObservationUnavailableReason | null;
  readonly origin: DisplayCommittedOrigin | null; readonly observation: DisplayNumericObservation | null;
  readonly stopReason: string; readonly incomplete: true;
  readonly acceptance: "unaccepted_local_candidate"; readonly authority: "none"; readonly owner: "not_established";
  readonly nativeTaskAnswer: "not_established"; readonly safeToProject: false; readonly lifecycle: "settled_display_data_only";
  readonly warning: typeof OBSERVATION_WARNING;
}
export interface PreviewSourceContext {
  readonly origin: Readonly<CommittedSourceOrigin>; readonly snapshotId: string; readonly fileId: string;
  readonly metadataFingerprint: string; readonly sourceText: string; readonly taskSha256: string;
  readonly requestId: string; readonly investigationId: string;
}

/** Closed data inspection only. It does not authenticate any issuer or DTO. */
export function closedObservationRecord(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  try {
    if (!value || typeof value !== "object" || isProxy(value) || Array.isArray(value)) return null;
    const proto = Object.getPrototypeOf(value); if (proto !== Object.prototype && proto !== null) return null;
    const descriptors = Object.getOwnPropertyDescriptors(value), actual = Reflect.ownKeys(descriptors);
    if (actual.length !== keys.length || actual.some(k => typeof k !== "string" || !keys.includes(k))) return null;
    const data: Record<string, unknown> = Object.create(null);
    for (const key of keys) { const d = descriptors[key]; if (!d || !("value" in d) || !d.enumerable) return null; data[key] = d.value; }
    return data;
  } catch { return null; }
}
function array(value: unknown, min: number, max: number, check: (entry: unknown, index: number) => boolean): boolean {
  try {
    if (!Array.isArray(value) || isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
    const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
    if (!Number.isSafeInteger(length) || length < min || length > max || Reflect.ownKeys(value).length !== length + 1) return false;
    for (let i = 0; i < length; i++) { const d = Object.getOwnPropertyDescriptor(value, String(i)); if (!d || !("value" in d) || !d.enumerable || !check(d.value, i)) return false; }
    return true;
  } catch { return false; }
}
const string = (v: unknown, max = 128): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !/[\x00-\x1f\x7f]/u.test(v);
const id = (v: unknown): v is string => string(v) && /^[A-Za-z0-9_.-]+$/u.test(v);
const identifier = (v: unknown): v is string => string(v, 96) && /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(v);
const hash = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const oid = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{40}$/u.test(v);
const integer = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const numeric = (v: unknown): v is string => string(v, 64) && Number.isFinite(Number(v)) && String(Number(v)) === v;
const words = (v: unknown, max = 3) => array(v, 1, max, x => typeof x === "string" && /^[a-z]{2,24}$/u.test(x));
function relative(v: unknown): v is string { if (typeof v !== "string") return false; try { validateRelativeSourcePath(v); return true; } catch { return false; } }
function source(value: unknown): boolean {
  const r = closedObservationRecord(value, ["snapshotId", "fileId", "path", "contentFingerprint", "sourceTextSha256", "sourceBytes"]);
  return !!r && id(r.snapshotId) && id(r.fileId) && relative(r.path) && typeof r.contentFingerprint === "string" && /^metadata-sha256:[a-f0-9]{64}$/u.test(r.contentFingerprint) && hash(r.sourceTextSha256) && integer(r.sourceBytes, 1, 32768);
}
function citation(value: unknown): value is NumericDiscoveryCitation {
  const r = closedObservationRecord(value, ["source", "offsets", "coordinates", "normalizedSpanSha256"]);
  if (!r || !source(r.source) || !hash(r.normalizedSpanSha256)) return false;
  const o = closedObservationRecord(r.offsets, ["unit", "start", "end", "endExclusive"]), c = closedObservationRecord(r.coordinates, ["unit", "startLine", "startColumn", "endLine", "endColumn", "endExclusive"]);
  return !!o && !!c && o.unit === "utf16_code_units" && o.endExclusive === true && integer(o.start, 0, 32768) && integer(o.end, o.start + 1, 32768) &&
    c.unit === "one_based_utf16_columns" && c.endExclusive === true && integer(c.startLine, 1, 32769) && integer(c.endLine, c.startLine, 32769) && integer(c.startColumn, 1, 32769) && integer(c.endColumn, 1, 32769);
}
function declaration(value: unknown): boolean {
  const r = closedObservationRecord(value, ["identifier", "parameterIdentifier", "citation"]); return !!r && identifier(r.identifier) && identifier(r.parameterIdentifier) && citation(r.citation);
}
function branches(value: unknown): boolean {
  return array(value, 1, 16, (v, index) => { const r = closedObservationRecord(v, ["ordinal", "comparator", "threshold", "output", "condition", "thresholdCitation", "outputCitation"]);
    return !!r && r.ordinal === index + 1 && r.comparator === "<" && numeric(r.threshold) && numeric(r.output) && citation(r.condition) && citation(r.thresholdCitation) && citation(r.outputCitation); });
}
function otherwise(value: unknown): boolean { const r = closedObservationRecord(value, ["output", "outputCitation"]); return !!r && numeric(r.output) && citation(r.outputCitation); }
function inspection(value: unknown): boolean {
  const r = closedObservationRecord(value, ["admittedFiles", "fullyParsedFiles", "scope", "uniqueness", "wholeRepositoryCoverage", "otherImplementations", "unsupportedSourceForms"]);
  return !!r && r.admittedFiles === 1 && r.fullyParsedFiles === 1 && r.scope === "one_admitted_source_file" && r.uniqueness === "supported_matches_in_this_file_only" && r.wholeRepositoryCoverage === "not_established" && r.otherImplementations === "not_excluded" && r.unsupportedSourceForms === "not_excluded";
}
function authority(r: Record<string, unknown>): boolean { return r.acceptance === "unaccepted_local_candidate" && r.authority === "none" && r.owner === "not_established" && r.nativeTaskAnswer === "not_established" && r.safeToProject === false; }
function displayRelevance(value: unknown): boolean {
  const r = closedObservationRecord(value, ["inputRoleTokens", "outputRoleTokens", "contextIdentifiers", "context", "valuesProvidedByTask"]);
  return !!r && words(r.inputRoleTokens) && words(r.outputRoleTokens) && r.valuesProvidedByTask === false && array(r.contextIdentifiers, 0, 16, identifier) && array(r.context, 0, 16, x => {
    const c = closedObservationRecord(x, ["predicate", "citation"]); return !!c && (c.predicate === "calls" || c.predicate === "contains") && citation(c.citation); });
}
function display(value: unknown): boolean {
  const r = closedObservationRecord(value, ["profile", "declaration", "branches", "otherwise", "relevance", "inspection"]);
  return !!r && r.profile === "numeric_discovery_preview/1" && declaration(r.declaration) && branches(r.branches) && otherwise(r.otherwise) && displayRelevance(r.relevance) && inspection(r.inspection);
}
function origin(value: unknown): boolean {
  const r = closedObservationRecord(value, ["projectId", "repositoryId", "commitOid", "treeOid", "blobOid", "path", "sourceBytes", "sourceSha256", "scope", "worktreeFreshness"]);
  return !!r && id(r.projectId) && id(r.repositoryId) && oid(r.commitOid) && oid(r.treeOid) && oid(r.blobOid) && relative(r.path) && integer(r.sourceBytes, 1, 32768) && hash(r.sourceSha256) && r.scope === "one_selected_committed_source_file" && r.worktreeFreshness === "not_claimed";
}

/** Pure serialization/schema check, NOT trusted issuance. A copied DTO passing
 * this validator gains no admission/source/authorization privileges. */
export function validateCommittedSourceObservationEnvelope(value: unknown, maxBytes = COMMITTED_OBSERVATION_MAX_BYTES): value is CommittedSourceObservationEnvelope {
  try {
    if (!integer(maxBytes, 1, COMMITTED_OBSERVATION_MAX_BYTES)) return false;
    const r = closedObservationRecord(value, ["profile", "requestId", "taskSha256", "status", "reason", "origin", "observation", "stopReason", "incomplete", "acceptance", "authority", "owner", "nativeTaskAnswer", "safeToProject", "lifecycle", "warning"]);
    if (!r || r.profile !== "committed_source_observation/1" || !id(r.requestId) || !hash(r.taskSha256) || !authority(r) || r.incomplete !== true || r.lifecycle !== "settled_display_data_only" || r.warning !== OBSERVATION_WARNING || typeof r.stopReason !== "string" || !OBSERVATION_STOP_REASONS.includes(r.stopReason)) return false;
    if (r.origin !== null && !origin(r.origin)) return false;
    if (r.status === "available") { if (r.reason !== null || r.origin === null || !display(r.observation)) return false; }
    else if (r.status === "unavailable") { if (r.observation !== null || typeof r.reason !== "string" || !["authorization_refused", "source_refused", "cancelled", "expired", "preview_unavailable", "citation_invalid", "invalid_output", "internal_failure"].includes(r.reason)) return false; }
    else return false;
    const typed = value as CommittedSourceObservationEnvelope;
    if (typed.observation && typed.origin) {
      const o = typed.observation, expected = o.declaration.citation.source;
      const cites = [o.declaration.citation, ...o.branches.flatMap(b => [b.condition, b.thresholdCitation, b.outputCitation]), o.otherwise.outputCitation, ...o.relevance.context.map(c => c.citation)];
      if (!cites.every(c => c.source.path === typed.origin!.path && c.source.sourceTextSha256 === typed.origin!.sourceSha256 && c.source.sourceBytes === typed.origin!.sourceBytes && c.source.snapshotId === expected.snapshotId && c.source.fileId === expected.fileId && c.source.contentFingerprint === expected.contentFingerprint)) return false;
    }
    return Buffer.byteLength(JSON.stringify(value), "utf8") <= maxBytes;
  } catch { return false; }
}

/** Pure source/byte verification only; the coordinator separately requires the
 * real owned Runner result. This function cannot issue a trusted observation. */
export function verifyNumericPreviewForSource(value: unknown, context: PreviewSourceContext): value is Extract<NumericDiscoveryPreview, { status: "available" }> {
  try {
    const r = closedObservationRecord(value, ["profile", "status", "observation", "inspection", "stopReason", "authority", "acceptance", "owner", "nativeTaskAnswer", "safeToProject", "lifecycle"]);
    if (!r || r.profile !== "numeric_discovery_preview/1" || r.status !== "available" || !authority(r) || r.lifecycle !== "settled_display_data_only" || !inspection(r.inspection) || typeof r.stopReason !== "string" || !OBSERVATION_STOP_REASONS.includes(r.stopReason)) return false;
    const o = closedObservationRecord(r.observation, ["task", "requestId", "investigationId", "snapshotId", "lineage", "declaration", "domain", "branches", "otherwise", "relevance"]);
    if (!o || o.requestId !== context.requestId || o.investigationId !== context.investigationId || o.snapshotId !== context.snapshotId || o.domain !== "finite_number" || !declaration(o.declaration) || !branches(o.branches) || !otherwise(o.otherwise)) return false;
    const task = closedObservationRecord(o.task, ["originalSha256", "normalizedSha256", "runnerSha256", "objectiveId", "objectiveProfile"]), lineage = closedObservationRecord(o.lineage, ["factId", "definitionFactId", "readOperationId", "parseOperationId", "extractorId", "extractorVersion"]);
    if (!task || task.originalSha256 !== context.taskSha256 || task.runnerSha256 !== context.taskSha256 || !hash(task.normalizedSha256) || !id(task.objectiveId) || task.objectiveProfile !== "numeric_decision_discovery/1" || !lineage || !id(lineage.factId) || !id(lineage.definitionFactId) || !id(lineage.readOperationId) || !id(lineage.parseOperationId) || lineage.extractorId !== "numeric-decision-fact-extractor" || lineage.extractorVersion !== "1") return false;
    const rel = closedObservationRecord(o.relevance, ["basis", "inputRoleTokens", "outputRoleTokens", "contextIdentifiers", "context", "valuesProvidedByTask"]);
    if (!rel || rel.basis !== "parsed_declarations_and_committed_same_file_calls" || !words(rel.inputRoleTokens) || !words(rel.outputRoleTokens) || rel.valuesProvidedByTask !== false || !array(rel.contextIdentifiers, 0, 16, identifier) || !array(rel.context, 0, 16, x => {
      const c = closedObservationRecord(x, ["factId", "predicate", "citation"]); return !!c && id(c.factId) && (c.predicate === "calls" || c.predicate === "contains") && citation(c.citation); })) return false;
    const text = context.sourceText, bytes = Buffer.from(text, "utf8"), actual = context.origin;
    if (bytes.length !== actual.sourceBytes || bytes.length > 32768 || sourceSha256(bytes) !== actual.sourceSha256 || gitObjectOid("blob", bytes) !== actual.blobOid || !oid(actual.commitOid) || !oid(actual.treeOid) || !relative(actual.path)) return false;
    const typed = value as Extract<NumericDiscoveryPreview, { status: "available" }>;
    const observation = typed.observation;
    const citations = [observation.declaration.citation, ...observation.branches.flatMap(b => [b.condition, b.thresholdCitation, b.outputCitation]), observation.otherwise.outputCitation, ...observation.relevance.context.map(c => c.citation)];
    const starts = [0]; for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
    const offset = (line: number, column: number) => line <= starts.length ? starts[line - 1]! + column - 1 : -1;
    const position = (at: number) => { let row = 0; while (row + 1 < starts.length && starts[row + 1]! <= at) row++; return { line: row + 1, column: at - starts[row]! + 1 }; };
    for (const c of citations) {
      const s = c.source, a = c.offsets, p = c.coordinates;
      const start = position(a.start), end = position(a.end);
      if (s.snapshotId !== context.snapshotId || s.fileId !== context.fileId || s.path !== actual.path || s.contentFingerprint !== context.metadataFingerprint || s.sourceTextSha256 !== actual.sourceSha256 || s.sourceBytes !== bytes.length || a.end > text.length || offset(p.startLine, p.startColumn) !== a.start || offset(p.endLine, p.endColumn) !== a.end ||
        p.startLine !== start.line || p.startColumn !== start.column || p.endLine !== end.line || p.endColumn !== end.column ||
        createHash("sha256").update(text.slice(a.start, a.end).replaceAll("\r\n", "\n").replaceAll("\r", "\n"), "utf8").digest("hex") !== c.normalizedSpanSha256) return false;
    }
    const declarationRange = observation.declaration.citation.offsets;
    const parsedDeclaration = /\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*number\s*\)/u.exec(text.slice(declarationRange.start, declarationRange.end));
    if (!parsedDeclaration || parsedDeclaration[1] !== observation.declaration.identifier || parsedDeclaration[2] !== observation.declaration.parameterIdentifier) return false;
    const actualReturn = (c: NumericDiscoveryCitation) => c.offsets.start >= declarationRange.start && c.offsets.end <= declarationRange.end && /\breturn\s*$/u.test(text.slice(Math.max(declarationRange.start, c.offsets.start - 128), c.offsets.start));
    let previous = -Infinity;
    let priorOffset = declarationRange.start;
    for (const b of observation.branches) {
      const threshold = text.slice(b.thresholdCitation.offsets.start, b.thresholdCitation.offsets.end), output = text.slice(b.outputCitation.offsets.start, b.outputCitation.offsets.end), condition = text.slice(b.condition.offsets.start, b.condition.offsets.end);
      if (String(Number(threshold)) !== b.threshold || Number(b.threshold) <= previous || String(Number(output)) !== b.output || condition.replace(/\s+/gu, "") !== observation.declaration.parameterIdentifier + "<" + threshold.replace(/\s+/gu, "") ||
        b.condition.offsets.start < priorOffset || b.condition.offsets.end > declarationRange.end || b.thresholdCitation.offsets.start < b.condition.offsets.start || b.thresholdCitation.offsets.end > b.condition.offsets.end || b.outputCitation.offsets.start < b.condition.offsets.end || !actualReturn(b.outputCitation)) return false;
      previous = Number(b.threshold); priorOffset = b.outputCitation.offsets.end;
    }
    return observation.otherwise.outputCitation.offsets.start >= priorOffset && actualReturn(observation.otherwise.outputCitation) && String(Number(text.slice(observation.otherwise.outputCitation.offsets.start, observation.otherwise.outputCitation.offsets.end))) === observation.otherwise.output;
  } catch { return false; }
}
