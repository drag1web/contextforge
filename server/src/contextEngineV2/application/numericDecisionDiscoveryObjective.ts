import { createHash } from "node:crypto";
import { inspectNumericDecisionExtraction, type NumericDecisionObservation } from "../adapters/extraction/numericDecisionFactExtractorCore.js";
import type { NumericGuardSourceIdentity } from "../adapters/extraction/numericGuardFactExtractorCore.js";
import type { ExtractionResult } from "../ports/factExtractorPort.js";
import type { FactRecord } from "../contracts/index.js";

export const NUMERIC_DECISION_DISCOVERY_PROFILE = "numeric_decision_discovery/1" as const;
export interface NumericDecisionDiscoveryObjective {
  readonly profile: typeof NUMERIC_DECISION_DISCOVERY_PROFILE;
  readonly intent: "discover_current_local_numeric_decision";
  readonly id: string;
  readonly originalRequest: string;
  readonly normalizedRequest: string;
  readonly originalRequestSha256: string;
  readonly normalizedRequestSha256: string;
  readonly consumedRange: Readonly<{ start: 0; end: number }>;
  readonly inputRoleTokens: readonly string[];
  readonly outputRoleTokens: readonly string[];
  readonly required: Readonly<{ orderedThresholdComparisons: true; numericOutputs: true; thresholdValues: "unknown"; outputValues: "unknown" }>;
}
export interface NumericDecisionDiscoveryRelevance {
  readonly profile: "parsed_numeric_role_relevance/1";
  readonly scope: "whole_single_source_file";
  readonly parameterIdentifier: string;
  readonly functionIdentifier: string;
  readonly inputRoleTokens: readonly string[];
  readonly outputRoleTokens: readonly string[];
  readonly contextIdentifiers: readonly string[];
  readonly contextFactIds: readonly string[];
  readonly valuesProvidedByTask: false;
}
const issued = new WeakSet<object>(); // Objective issuance only; never admission/session authority.
const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
const role = (value: string): readonly string[] | undefined => {
  const words = value.split(/[ -]+/u);
  return words.length >= 1 && words.length <= 3 && new Set(words).size === words.length &&
    words.every((word) => /^[a-z]{2,24}$/u.test(word) && !["and", "or", "not", "without", "the", "to", "an"].includes(word)) ? Object.freeze(words) : undefined;
};
/** Closed discovery grammar, not an NL classifier. No values, source name,
 * filename, expected answer or application-specific vocabulary is supplied. */
export function parseNumericDecisionDiscoveryObjective(request: string):
  | Readonly<{ status: "accepted"; objective: NumericDecisionDiscoveryObjective }>
  | Readonly<{ status: "rejected"; reason: "unsupported_discovery_objective" }> {
  const reject = () => Object.freeze({ status: "rejected", reason: "unsupported_discovery_objective" } as const);
  if (typeof request !== "string" || !request.length || request.length > 512 || /[^\x20-\x7e\t\r\n]/u.test(request)) return reject();
  const normalized = request.replace(/[ \t\r\n]+/gu, " ").trim().toLowerCase().replace(/\.$/u, "");
  const match = /^(?:locate|find|discover) (?:the|a) source-backed function that maps numeric ([a-z -]+) to (?:a|an) ([a-z -]+), and identify its ordered threshold comparisons and numeric return values$/u.exec(normalized);
  const input = match && role(match[1]!), output = match && role(match[2]!);
  if (!input || !output) return reject();
  const objective = freeze<NumericDecisionDiscoveryObjective>({ profile: NUMERIC_DECISION_DISCOVERY_PROFILE,
    intent: "discover_current_local_numeric_decision", id: `numeric_decision_discovery_${sha(NUMERIC_DECISION_DISCOVERY_PROFILE + "\0" + normalized)}`,
    originalRequest: request, normalizedRequest: normalized, originalRequestSha256: sha(request), normalizedRequestSha256: sha(normalized),
    consumedRange: { start: 0, end: request.length }, inputRoleTokens: input, outputRoleTokens: output,
    required: { orderedThresholdComparisons: true, numericOutputs: true, thresholdValues: "unknown", outputValues: "unknown" } });
  issued.add(objective); return Object.freeze({ status: "accepted", objective });
}
export function isNumericDecisionDiscoveryObjective(value: unknown): value is NumericDecisionDiscoveryObjective {
  return !!value && typeof value === "object" && issued.has(value);
}
const identifierTokens = (value: string): string[] => /^[A-Za-z_$][A-Za-z0-9_$]{0,95}$/u.test(value)
  ? value.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").replace(/([A-Z])([A-Z][a-z])/gu, "$1 $2").toLowerCase().split(/[_$ ]+/u).filter(Boolean) : [];
export type NumericDecisionDiscoveryMatch =
  | Readonly<{ status: "match"; observation: NumericDecisionObservation; relevance: NumericDecisionDiscoveryRelevance }>
  | Readonly<{ status: "abstain"; reason: "unissued_discovery_objective" | "unissued_or_incomplete_extraction" | "discovery_source_mismatch" | "ambiguous_discovery_match" | "unrelated_discovery_roles"; matchCount: number }>;

/** Local comparison, NOT an authority token. Assembly separately authenticates
 * original parser/session, whole-file read, native purpose and atomic commit.
 * Call context must be from its genuine pre-clone relationship extraction and
 * all contextFactIds must subsequently be checked against committed records. */
export function matchNumericDecisionDiscovery(objective: NumericDecisionDiscoveryObjective, extraction: ExtractionResult,
  current: NumericGuardSourceIdentity, content: string, relationships?: ExtractionResult): NumericDecisionDiscoveryMatch {
  const abstain = (reason: Extract<NumericDecisionDiscoveryMatch, { status: "abstain" }>["reason"], matchCount = 0): NumericDecisionDiscoveryMatch => Object.freeze({ status: "abstain", reason, matchCount });
  if (!isNumericDecisionDiscoveryObjective(objective)) return abstain("unissued_discovery_objective");
  const inspection = inspectNumericDecisionExtraction(extraction);
  if (!inspection || inspection.reason !== "complete" || inspection.observations.length > 16) return abstain("unissued_or_incomplete_extraction");
  if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > 32768 ||
    current.sourceTextSha256 !== sha(content) || current.sourceBytes !== Buffer.byteLength(content, "utf8")) return abstain("discovery_source_mismatch");
  const keys = ["snapshotId", "fileId", "path", "contentFingerprint", "sourceTextSha256", "sourceBytes"] as const;
  const starts = [0]; for (let i = 0; i < content.length; i += 1) if (content[i] === "\n") starts.push(i + 1);
  const span = (fact: FactRecord): { start: number; end: number } | undefined => {
    const s = fact.source;
    if (s.kind !== "source_span" || s.snapshotId !== current.snapshotId || s.fileId !== current.fileId || s.path !== current.path ||
      s.contentFingerprint !== current.contentFingerprint || !Number.isInteger(s.startLine) || !Number.isInteger(s.endLine) ||
      s.startLine < 1 || s.endLine < s.startLine || s.endLine > starts.length || s.startColumn < 1 || s.endColumn < 1) return undefined;
    const start = starts[s.startLine - 1]! + s.startColumn - 1, end = starts[s.endLine - 1]! + s.endColumn - 1;
    return start >= 0 && end > start && end <= content.length ? { start, end } : undefined;
  };
  const nativeFacts = relationships && relationships.facts.length <= 512 ? relationships.facts.filter((fact) =>
    fact.status === "active" && fact.snapshotId === current.snapshotId && fact.provenance.extractorId === "typescript-javascript-fact-extractor" && span(fact)) : [];
  const declarations = nativeFacts.filter((fact) => fact.kind === "relation" && fact.predicate === "contains" &&
    fact.subject.kind === "module" && fact.subject.fileId === current.fileId &&
    fact.object.fileId === current.fileId && fact.object.attributes?.declarationSyntax === "FunctionDeclaration" &&
    content.slice(span(fact)!.start, span(fact)!.end) === fact.object.displayName);
  const matches: Extract<NumericDecisionDiscoveryMatch, { status: "match" }>[] = [];
  for (const observation of inspection.observations) {
    if (!keys.every((key) => current[key] === observation.source[key])) return abstain("discovery_source_mismatch");
    const entity = extraction.entities.find((value) => value.id === observation.functionEntityId && value.kind === "function" && value.fileId === current.fileId);
    if (!entity) continue;
    const p = observation.ranges.parameter, fn = observation.ranges.function;
    if (p.start < fn.start || p.end > fn.end || p.end - p.start > 128) continue;
    const parameter = /^([A-Za-z_$][A-Za-z0-9_$]{0,95})\s*:\s*number$/u.exec(content.slice(p.start, p.end));
    if (!parameter) continue;
    const input = identifierTokens(parameter[1]!), output = identifierTokens(entity.displayName);
    if (!objective.outputRoleTokens.every((token) => output.includes(token))) continue;
    const missing = objective.inputRoleTokens.filter((token) => !input.includes(token) && !output.includes(token));
    let contextIdentifiers: string[] = [], contextFactIds: string[] = [];
    if (missing.length) {
      const definitions = declarations.filter((fact) => fact.kind === "relation" && fact.object.displayName === entity.displayName && span(fact)!.start >= fn.start && span(fact)!.end <= fn.end);
      const definition = definitions[0];
      if (definitions.length !== 1 || !definition || definition.kind !== "relation") continue;
      const calls = nativeFacts.filter((fact) => fact.kind === "relation" && fact.predicate === "calls" && fact.object.id === definition.object.id &&
        fact.subject.fileId === current.fileId && (fact.subject.kind === "function" || fact.subject.kind === "component"));
      for (const call of calls) {
        if (call.kind !== "relation" || !missing.every((token) => identifierTokens(call.subject.displayName).includes(token))) continue;
        const callerDefinitions = declarations.filter((fact) => fact.kind === "relation" && fact.object.id === call.subject.id);
        if (callerDefinitions.length !== 1) continue;
        contextIdentifiers = [call.subject.displayName]; contextFactIds = [definition.id, call.id, callerDefinitions[0]!.id].sort(); break;
      }
      if (!contextFactIds.length) continue;
    }
    // At least the input-role head must name the actual numeric parameter;
    // caller context cannot turn an unrelated parameter into the requested one.
    if (!input.includes(objective.inputRoleTokens[objective.inputRoleTokens.length - 1]!)) continue;
    matches.push(freeze<Extract<NumericDecisionDiscoveryMatch, { status: "match" }>>({ status: "match", observation, relevance: { profile: "parsed_numeric_role_relevance/1", scope: "whole_single_source_file",
      parameterIdentifier: parameter[1]!, functionIdentifier: entity.displayName, inputRoleTokens: objective.inputRoleTokens,
      outputRoleTokens: objective.outputRoleTokens, contextIdentifiers, contextFactIds, valuesProvidedByTask: false } }));
  }
  return matches.length === 1 ? matches[0]! : abstain(matches.length > 1 ? "ambiguous_discovery_match" : "unrelated_discovery_roles", matches.length);
}
