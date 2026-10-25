import { isPreparedContextEngineShadowInput, assertContextEngineShadowInputEquivalent } from "../shadow/shadowInputPreparation.js";
import { pathMatchesNegativeConstraints } from "../domain/negativeConstraintMatcher.js";
import { isSecretLikePath } from "../../selection/safetyPolicy.js";
import type { ContextEngineShadowCanonicalInput, RetrievalBasisNonactivationReason } from "../shadow/shadowTypes.js";
import type { FileDescriptor } from "../contracts/repository.js";
import type { ProjectInventoryFile, ProjectInventoryFileRole } from "../../scanner/projectInventoryScanner.js";
import type { RetrievalSuggestion } from "./retrievalBasis.js";

// Local discovery ceilings only. Nothing here changes Runner budgets or grants
// source access. Work done by canonical revalidation retains its own M1A caps.
export const RETRIEVAL_CANDIDATE_LIMITS = Object.freeze({
  direct: 16, expanded: 8, total: 24, relationshipHops: 1,
  metadataItemsPerFile: 96, metadataItems: 8192,
  importsPerSeed: 32, imports: 128, evidencePerCandidate: 3,
  evidenceRecords: 72, resultBytes: 524288,
});
type Channel = "proposed_path" | "path" | "name" | "role" | "routePath" |
  "imports" | "exports" | "symbols" | "textHints" | "semanticFacts";
export type DiscoverySuggestionReference = Readonly<Pick<RetrievalSuggestion,
  "id" | "kind" | "provenance" | "parentIdentity" | "transformation">>;
export type DiscoveryEvidence = Readonly<{
  kind: "metadata_match"; channel: Channel; suggestionId: string;
}> | Readonly<{
  kind: "relative_import"; sourceFileId: string; sourcePath: string;
  sourceFingerprint: string; hops: 1;
}>;
export interface RetrievalInspectionCandidate {
  readonly fileId: string;
  readonly snapshotId: string;
  readonly normalizedPath: string;
  /** Canonical metadata fingerprint, NOT a source-byte hash. */
  readonly descriptorFingerprint: string;
  readonly discovery: "direct" | "expanded";
  readonly suggestions: readonly DiscoverySuggestionReference[];
  readonly evidence: readonly DiscoveryEvidence[];
  readonly evidenceOmitted: number;
}
export interface DiscoveryCounters {
  snapshotFiles: number; eligibleFiles: number; rejectedFiles: number;
  actionSuggestionsIgnored: number; unsupportedRoleSuggestions: number;
  examinedMetadataItems: number; omittedMetadataItems: number;
  directMatchedFiles: number; directOmitted: number;
  expandedMatchedFiles: number; expandedOmitted: number;
  examinedImports: number; omittedImports: number;
  unresolvedImports: number; ambiguousImports: number; unsupportedImports: number;
  blockedRelationshipTargets: number; duplicateRelationships: number;
  evidenceRecords: number; evidenceOmitted: number;
}
export interface RetrievalCandidateDiscovery {
  readonly schemaVersion: 1;
  readonly algorithmVersion: 1;
  readonly status: "candidates" | "no_discovery";
  readonly reason: "basis_absent" | "basis_not_activated" | "semantic_constraint_unresolved" | "no_match" | null;
  readonly nonactivationReason: RetrievalBasisNonactivationReason | null;
  readonly snapshotId: string;
  readonly snapshotRootFingerprint: string;
  readonly basisIdentity: string | null;
  readonly retrievalMetadataIdentity: string | null;
  readonly coverage: Readonly<{
    totalInventoryFiles: number; scannedInventoryFiles: number; scannerTruncated: boolean;
    snapshotTruncated: boolean; snapshotReasons: readonly string[]; snapshotOmittedPaths: number;
    upstreamSuggestionOmissions: number; basisSuggestionOmissions: number;
  }> | null;
  readonly candidates: readonly RetrievalInspectionCandidate[];
  readonly counters: Readonly<DiscoveryCounters>;
  readonly truncated: Readonly<{ candidates: boolean; metadata: boolean; relationships: boolean; evidence: boolean }>;
}
export class RetrievalCandidateDiscoveryError extends Error {
  constructor(readonly code: "unprepared_canonical" | "unsupported_snapshot" | "basis_inconsistent" | "result_bounds") {
    super(code); this.name = "RetrievalCandidateDiscoveryError";
  }
}
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
// These are actual scanner role labels. "unknown" is deliberately not an anchor.
const ROLES: readonly ProjectInventoryFileRole[] = [
  "app-entry", "page", "layout", "component", "ui-component", "api-route", "client-api",
  "server-entry", "service", "repository", "db-schema", "store", "types", "utility",
  "hook", "style", "config", "docs", "test", "asset", "data", "runtime",
];
const SEMANTIC_STRINGS = ["declarations", "references", "assignments", "objectProperties",
  "typeFields", "stateSymbols", "translationKeys", "stringLiterals", "routePaths"] as const;
function metadataCount(f: ProjectInventoryFile): number {
  let count = 3 + (f.routePath === undefined ? 0 : 1) + f.imports.length + f.exports.length + f.symbols.length + f.textHints.length;
  const s = f.semanticFacts;
  if (s) {
    for (const key of SEMANTIC_STRINGS) count += s[key]?.length ?? 0;
    count += s.translationEntries.length * 2;
    for (const entry of s.structuredEntries ?? []) count += entry.values.length * 2;
  }
  return count;
}
// Explicit M1A-sealed channels only; never contentPreview, symbolSyntax,
// arbitrary attributes, recursive serialization or physical source content.
function* metadata(f: ProjectInventoryFile): Generator<readonly [Channel, string]> {
  yield ["path", f.path]; yield ["name", f.name]; yield ["role", f.role];
  if (f.routePath !== undefined) yield ["routePath", f.routePath];
  for (const key of ["imports", "exports", "symbols", "textHints"] as const) {
    for (const value of f[key]) yield [key, value];
  }
  const s = f.semanticFacts;
  if (!s) return;
  for (const key of SEMANTIC_STRINGS) for (const value of s[key] ?? []) yield ["semanticFacts", value];
  for (const pair of s.translationEntries) { yield ["semanticFacts", pair.key]; yield ["semanticFacts", pair.value]; }
  for (const entry of s.structuredEntries ?? []) for (const pair of entry.values) {
    yield ["semanticFacts", pair.key]; yield ["semanticFacts", pair.value];
  }
}
function termPattern(s: RetrievalSuggestion): RegExp | null {
  if (s.kind !== "literal_term" && s.kind !== "concept") return null;
  // No stemming, translation, camel-case splitting, substring fragments or
  // action-to-file inference. Unicode token/phrase boundaries remain literal.
  if ((s.value.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3) return null;
  const escaped = s.value.toLowerCase().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp("(?:^|[^\\p{L}\\p{N}_])" + escaped + "(?=$|[^\\p{L}\\p{N}_])", "u");
}
function reference(s: RetrievalSuggestion): DiscoverySuggestionReference {
  return Object.freeze({ id: s.id, kind: s.kind, provenance: s.provenance,
    parentIdentity: s.parentIdentity, transformation: s.transformation });
}
function candidate(d: FileDescriptor, discovery: "direct" | "expanded", suggestions: readonly DiscoverySuggestionReference[],
  evidence: readonly DiscoveryEvidence[], evidenceOmitted: number): RetrievalInspectionCandidate {
  return Object.freeze({ fileId: d.id, snapshotId: d.snapshotId, normalizedPath: d.normalizedPath,
    descriptorFingerprint: d.contentFingerprint, discovery, suggestions: Object.freeze([...suggestions]),
    evidence: Object.freeze([...evidence]), evidenceOmitted });
}
type Resolution = { status: "resolved"; target: FileDescriptor } |
  { status: "unsupported" | "unresolved" | "ambiguous" };
const MODULE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"] as const;
function resolveImport(source: FileDescriptor, specifier: string, files: ReadonlyMap<string, FileDescriptor>): Resolution {
  if (!MODULE_EXTENSIONS.some((e) => source.normalizedPath.endsWith(e)) ||
    !(specifier.startsWith("./") || specifier.startsWith("../")) ||
    /[\\%?#:*\p{Cc}\p{Cf}]/u.test(specifier) || specifier.endsWith("/")) return { status: "unsupported" };
  const parts = source.normalizedPath.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === ".") continue;
    if (part === "..") { if (!parts.length) return { status: "unsupported" }; parts.pop(); }
    else { if (!part) return { status: "unsupported" }; parts.push(part); }
  }
  const path = parts.join("/"), last = parts.at(-1) ?? "";
  // Only explicit-extension, exact descriptor edges are admitted. Extensionless
  // probes detect ambiguity but NEVER implement TS/Node/framework resolution.
  if (!last.includes(".")) {
    const alternatives = MODULE_EXTENSIONS.flatMap((e) => [files.get(path + e), files.get(path + "/index" + e)])
      .filter((d): d is FileDescriptor => d !== undefined);
    return { status: alternatives.length > 1 ? "ambiguous" : "unsupported" };
  }
  const target = files.get(path);
  return target ? { status: "resolved", target } : { status: "unresolved" };
}

/** Request-local metadata proposals only. Does not read, plan, execute or authorize. */
export function discoverRetrievalCandidates(input: ContextEngineShadowCanonicalInput): RetrievalCandidateDiscovery {
  if (!isPreparedContextEngineShadowInput(input)) throw new RetrievalCandidateDiscoveryError("unprepared_canonical");
  // Calls the genuine M1B private ownership/equivalence path, not a digest-only
  // reconstruction. Failures propagate; a present stale basis never disappears.
  assertContextEngineShadowInputEquivalent(input);
  const basis = input.retrievalBasis;
  const counters: DiscoveryCounters = { snapshotFiles: input.snapshot.files.length, eligibleFiles: 0, rejectedFiles: 0,
    actionSuggestionsIgnored: 0, unsupportedRoleSuggestions: 0, examinedMetadataItems: 0, omittedMetadataItems: 0,
    directMatchedFiles: 0, directOmitted: 0, expandedMatchedFiles: 0, expandedOmitted: 0,
    examinedImports: 0, omittedImports: 0, unresolvedImports: 0, ambiguousImports: 0, unsupportedImports: 0,
    blockedRelationshipTargets: 0, duplicateRelationships: 0, evidenceRecords: 0, evidenceOmitted: 0 };
  function finish(reason: RetrievalCandidateDiscovery["reason"], candidates: readonly RetrievalInspectionCandidate[] = []): RetrievalCandidateDiscovery {
    const result: RetrievalCandidateDiscovery = Object.freeze({ schemaVersion: 1, algorithmVersion: 1,
      status: candidates.length ? "candidates" : "no_discovery", reason,
      nonactivationReason: input.retrievalBasisPreparation?.status === "not_activated" ? input.retrievalBasisPreparation.reason : null,
      snapshotId: input.snapshot.id, snapshotRootFingerprint: input.snapshot.rootFingerprint,
      basisIdentity: basis?.basisIdentity ?? null, retrievalMetadataIdentity: basis?.identity.retrievalMetadataIdentity ?? null,
      coverage: basis ? Object.freeze({ totalInventoryFiles: input.inventory.totalFiles,
        scannedInventoryFiles: input.inventory.scannedFiles, scannerTruncated: input.inventory.truncated,
        snapshotTruncated: input.snapshot.truncation.truncated, snapshotReasons: Object.freeze([...input.snapshot.truncation.reasons]),
        snapshotOmittedPaths: input.snapshot.truncation.omittedPathCount ?? 0,
        upstreamSuggestionOmissions: input.retrievalBasisPreparation?.status === "prepared" ? input.retrievalBasisPreparation.omittedCount : 0,
        basisSuggestionOmissions: basis.admission.omittedCount }) : null,
      candidates: Object.freeze([...candidates]), counters: Object.freeze({ ...counters }),
      truncated: Object.freeze({ candidates: counters.directOmitted + counters.expandedOmitted > 0,
        metadata: counters.omittedMetadataItems > 0, relationships: counters.omittedImports > 0,
        evidence: counters.evidenceOmitted > 0 }) });
    if (candidates.length > RETRIEVAL_CANDIDATE_LIMITS.total || counters.evidenceRecords > RETRIEVAL_CANDIDATE_LIMITS.evidenceRecords ||
      Buffer.byteLength(JSON.stringify(result), "utf8") > RETRIEVAL_CANDIDATE_LIMITS.resultBytes) {
      throw new RetrievalCandidateDiscoveryError("result_bounds");
    }
    return result;
  }
  if (!basis) return finish(input.retrievalBasisPreparation?.status === "not_activated" ? "basis_not_activated" : "basis_absent");
  if (input.snapshot.source !== "legacy_inventory_adapter") throw new RetrievalCandidateDiscoveryError("unsupported_snapshot");
  if (basis.identity.snapshotId !== input.snapshot.id || basis.identity.snapshotRootFingerprint !== input.snapshot.rootFingerprint ||
    input.retrievalBasisPreparation?.status !== "prepared") throw new RetrievalCandidateDiscoveryError("basis_inconsistent");
  // There is no semantic-scope resolver in this increment. Do not pretend that
  // an unrelated name or an import edge proves compliance with such a scope.
  if (input.negativeConstraints.some((n) => n.kind === "semantic")) return finish("semantic_constraint_unresolved");
  const descriptors = new Map(input.snapshot.files.map((d) => [d.normalizedPath, d]));
  const inventory = new Map(input.inventory.files.map((f) => [f.path, f]));
  function eligible(d: FileDescriptor): boolean {
    return d.snapshotId === input.snapshot.id && descriptors.get(d.normalizedPath) === d && d.path === d.normalizedPath &&
      d.readable && !d.generated && d.secretRisk === "none" && !isSecretLikePath(d.normalizedPath) &&
      !pathMatchesNegativeConstraints(d.normalizedPath, input.negativeConstraints);
  }
  const needles = basis.suggestions.map((s) => ({ s, pattern: termPattern(s) }));
  counters.actionSuggestionsIgnored = basis.suggestions.filter((s) => s.kind === "action").length;
  counters.unsupportedRoleSuggestions = basis.suggestions.filter((s) => s.kind === "role" && !ROLES.includes(s.value.toLowerCase() as ProjectInventoryFileRole)).length;
  const direct: RetrievalInspectionCandidate[] = [];
  const directMatchedPaths = new Set<string>();
  for (const d of [...input.snapshot.files].sort((a, b) => compare(a.normalizedPath, b.normalizedPath))) {
    if (!eligible(d)) { counters.rejectedFiles += 1; continue; }
    counters.eligibleFiles += 1;
    const f = inventory.get(d.normalizedPath);
    if (!f) throw new RetrievalCandidateDiscoveryError("basis_inconsistent");
    const evidence: DiscoveryEvidence[] = [], matches = new Map<string, DiscoverySuggestionReference>();
    const evidenceKeys = new Set<string>();
    let omitted = 0;
    function admit(s: RetrievalSuggestion, channel: Channel): void {
      matches.set(s.id, reference(s));
      const key = channel + ":" + s.id;
      if (evidenceKeys.has(key)) return;
      evidenceKeys.add(key);
      if (evidence.length < RETRIEVAL_CANDIDATE_LIMITS.evidencePerCandidate) {
        evidence.push(Object.freeze({ kind: "metadata_match", channel, suggestionId: s.id }));
      } else omitted += 1;
    }
    for (const { s } of needles) if (s.kind === "proposed_path" && s.value === d.normalizedPath) {
      if (s.file?.fileId !== d.id || s.file.snapshotId !== d.snapshotId || s.file.canonicalFingerprint !== d.contentFingerprint) {
        throw new RetrievalCandidateDiscoveryError("basis_inconsistent");
      }
      admit(s, "proposed_path");
    }
    const itemCount = metadataCount(f);
    const allowance = Math.min(itemCount, RETRIEVAL_CANDIDATE_LIMITS.metadataItemsPerFile,
      RETRIEVAL_CANDIDATE_LIMITS.metadataItems - counters.examinedMetadataItems);
    counters.omittedMetadataItems += itemCount - allowance;
    const fields = metadata(f);
    for (let i = 0; i < allowance; i += 1) {
      const row = fields.next(); if (row.done) throw new RetrievalCandidateDiscoveryError("basis_inconsistent");
      const [channel, value] = row.value; counters.examinedMetadataItems += 1;
      for (const { s, pattern } of needles) {
        if (s.kind === "role") {
          if (channel === "role" && ROLES.includes(s.value.toLowerCase() as ProjectInventoryFileRole) && value === s.value.toLowerCase()) admit(s, channel);
        } else if (pattern && channel !== "role" && pattern.test(value.toLowerCase())) admit(s, channel);
      }
    }
    if (!matches.size) continue;
    counters.directMatchedFiles += 1;
    directMatchedPaths.add(d.normalizedPath);
    const refs = [...matches.values()].sort((a, b) => compare(a.id, b.id));
    if (direct.length < RETRIEVAL_CANDIDATE_LIMITS.direct) direct.push(candidate(d, "direct", refs, evidence, omitted));
    // Path iteration is stable; never relabel all remaining files as candidates.
  }
  counters.directOmitted = counters.directMatchedFiles - direct.length;
  const expanded = new Map<string, { descriptor: FileDescriptor; refs: Map<string, DiscoverySuggestionReference>;
    evidence: DiscoveryEvidence[]; sources: Set<string>; omitted: number }>();
  const expandedMatchedPaths = new Set<string>();
  for (const seed of direct) {
    const f = inventory.get(seed.normalizedPath)!, source = descriptors.get(seed.normalizedPath)!;
    const allowance = Math.min(f.imports.length, RETRIEVAL_CANDIDATE_LIMITS.importsPerSeed,
      RETRIEVAL_CANDIDATE_LIMITS.imports - counters.examinedImports);
    counters.omittedImports += f.imports.length - allowance;
    for (let i = 0; i < allowance; i += 1) {
      counters.examinedImports += 1;
      const resolution = resolveImport(source, f.imports[i]!, descriptors);
      if (resolution.status !== "resolved") {
        if (resolution.status === "ambiguous") counters.ambiguousImports += 1;
        else if (resolution.status === "unsupported") counters.unsupportedImports += 1;
        else counters.unresolvedImports += 1;
        continue;
      }
      const target = resolution.target;
      if (!eligible(target)) { counters.blockedRelationshipTargets += 1; continue; }
      // Never use the expansion quota to reclassify an omitted direct match.
      if (directMatchedPaths.has(target.normalizedPath)) { counters.duplicateRelationships += 1; continue; }
      expandedMatchedPaths.add(target.normalizedPath);
      let item = expanded.get(target.normalizedPath);
      if (!item) {
        if (expanded.size === RETRIEVAL_CANDIDATE_LIMITS.expanded) {
          const last = [...expanded.keys()].sort(compare).at(-1)!;
          if (compare(target.normalizedPath, last) >= 0) continue;
          expanded.delete(last);
        }
        item = { descriptor: target, refs: new Map(), evidence: [], sources: new Set(), omitted: 0 };
        expanded.set(target.normalizedPath, item);
      }
      for (const ref of seed.suggestions) item.refs.set(ref.id, ref);
      if (item.sources.has(source.id)) { counters.duplicateRelationships += 1; continue; }
      item.sources.add(source.id);
      if (item.evidence.length < RETRIEVAL_CANDIDATE_LIMITS.evidencePerCandidate) {
        item.evidence.push(Object.freeze({ kind: "relative_import", sourceFileId: source.id,
          sourcePath: source.normalizedPath, sourceFingerprint: source.contentFingerprint, hops: 1 }));
      } else item.omitted += 1;
    }
  }
  counters.expandedMatchedFiles = expandedMatchedPaths.size;
  const retained = [...expanded.values()].sort((a, b) => compare(a.descriptor.normalizedPath, b.descriptor.normalizedPath))
    .map((e) => candidate(e.descriptor, "expanded",
      [...e.refs.values()].sort((a, b) => compare(a.id, b.id)), e.evidence, e.omitted));
  counters.expandedOmitted = expandedMatchedPaths.size - retained.length;
  const candidates = [...direct, ...retained];
  counters.evidenceRecords = candidates.reduce((n, c) => n + c.evidence.length, 0);
  counters.evidenceOmitted = candidates.reduce((n, c) => n + c.evidenceOmitted, 0);
  return finish(candidates.length ? null : "no_match", candidates);
}
