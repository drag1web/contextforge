import {
  prepareContextEngineShadowInput, isPreparedContextEngineShadowInput,
  assertContextEngineShadowInputEquivalent,
} from "../shadow/shadowInputPreparation.js";
import type { PrepareContextEngineShadowInput } from "../shadow/shadowInputPreparation.js";
import type { ContextEngineShadowCanonicalInput } from "../shadow/shadowTypes.js";
import type { EntityId, SnapshotId } from "../contracts/ids.js";
import type { SourceSpan } from "../contracts/repository.js";
import type { ReadFileRequest, ReadRangeRequest, RepositoryReaderPort, RepositoryReadFailure, RepositoryReadResult } from "../ports/repositoryReaderPort.js";
import type { RepositorySearchPort, SearchResult } from "../ports/repositorySearchPort.js";
import { pathMatchesNegativeConstraints } from "../domain/negativeConstraintMatcher.js";
import { assertSourceSpanEvaluationConsistency } from "../domain/evaluationInvariants.js";
import { boundaryRecord, boundaryDigest, boundaryHash, boundaryPath, PrimaryBoundaryError } from "../validation/realWorld/primaryBoundaryData.js";
import { describeSyntheticSourceReadBasis } from "../validation/realWorld/primaryReadOnlyBoundary.js";
import type { createPrimaryReadOnlyBoundary, SyntheticSourceReadPermit } from "../validation/realWorld/primaryReadOnlyBoundary.js";
import { createPrimarySyntheticRepositoryPorts } from "../validation/realWorld/primarySyntheticRepositoryPorts.js";
import type { SyntheticReadSnapshot } from "../validation/realWorld/primarySyntheticRepositoryPorts.js";

export const SYNTHETIC_CANONICAL_BINDING_PROFILE = "rw02-s2-synthetic-canonical-binding" as const;
export type SyntheticCanonicalPreparationRequest = Required<Pick<PrepareContextEngineShadowInput,
  "normalizedTask" | "clarificationBasis" | "structuredTargets" | "protectedScopes" | "executionBasis" | "createdAt">>;
export interface SyntheticCanonicalSourceWitness {
  readonly profileId: typeof SYNTHETIC_CANONICAL_BINDING_PROFILE;
  readonly provenance: "authenticated_synthetic_bytes_to_owned_inventory";
  readonly executionAuthority: "none";
  readonly metadataIsByteSeal: false;
  readonly sourceDigest: string;
  readonly sourceSnapshotId: SnapshotId;
  readonly canonicalSnapshotId: SnapshotId;
  readonly canonicalStateDigest: string;
  readonly files: readonly Readonly<{
    path: string; bytes: number; byteDigest: string; metadataFingerprint: string;
    sourceFileId: EntityId; canonicalFileId: EntityId;
  }>[];
}
export class SyntheticCanonicalBindingError extends Error {
  constructor(readonly code: "canonical_not_issued" | "canonical_mismatch" | "canonical_changed" | "mapping_mismatch" | "provenance_unavailable" | "binding_closed" | "binding_cancelled") {
    super(code); this.name = "SyntheticCanonicalBindingError";
  }
}

/** In-process transport only; never serialize this object as a receipt. */
export interface SyntheticCanonicalRepositoryView {
  readonly reader: RepositoryReaderPort;
  readonly search: RepositorySearchPort;
  readonly searchCoverage: ReturnType<typeof createPrimarySyntheticRepositoryPorts>["searchCoverage"];
  readonly executionAuthority: "none";
  cancel(): void;
}

// S1 results must be closed, ordinary data before any identity is translated.
function transportRecord(raw: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SyntheticCanonicalBindingError("mapping_mismatch");
  const keys = Object.getOwnPropertyNames(raw);
  if (required.some((key) => !keys.includes(key)) || keys.some((key) => !required.includes(key) && !optional.includes(key))) {
    throw new SyntheticCanonicalBindingError("mapping_mismatch");
  }
  return boundaryRecord(raw, keys);
}

// Capture only bounded plain DATA, never invoke toJSON/getters or copy callbacks.
// This is not a sandbox against hostile Proxies or modified realm built-ins.
function captureData(raw: unknown, depth = 0, budget = { nodes: 0, bytes: 0 }): unknown {
  if (++budget.nodes > 8192 || depth > 12) throw new PrimaryBoundaryError("invalid_input");
  if (typeof raw === "string") {
    budget.bytes += Buffer.byteLength(raw, "utf8");
    if (budget.bytes > 256 * 1024) throw new PrimaryBoundaryError("invalid_input");
    return raw;
  }
  if (raw === null || typeof raw === "boolean" || (typeof raw === "number" && Number.isFinite(raw))) return raw;
  if (typeof raw !== "object" || raw === null) throw new PrimaryBoundaryError("invalid_input");
  const array = Array.isArray(raw), prototype = Object.getPrototypeOf(raw);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new PrimaryBoundaryError("invalid_input");
  const fields = Object.getOwnPropertyDescriptors(raw);
  if (array) {
    const length = fields.length.value as number;
    if (!Number.isSafeInteger(length) || length > 1024 || Reflect.ownKeys(fields).length !== length + 1) throw new PrimaryBoundaryError("invalid_input");
    return Array.from({ length }, (_, index) => {
      const field = fields[String(index)];
      if (!field || !("value" in field) || !field.enumerable) throw new PrimaryBoundaryError("invalid_input");
      return captureData(field.value, depth + 1, budget);
    });
  }
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(fields)) {
    if (typeof key !== "string" || !("value" in fields[key]) || !fields[key].enumerable) throw new PrimaryBoundaryError("invalid_input");
    result[key] = captureData(fields[key].value, depth + 1, budget);
  }
  return result;
}
function canonicalState(canonical: ContextEngineShadowCanonicalInput): string {
  if (!isPreparedContextEngineShadowInput(canonical)) throw new SyntheticCanonicalBindingError("canonical_not_issued");
  const state = boundaryHash(JSON.stringify(captureData(canonical)));
  try { assertContextEngineShadowInputEquivalent(canonical); }
  catch { throw new SyntheticCanonicalBindingError("canonical_mismatch"); }
  return state;
}

/** Request-local provenance custody, NOT a second canonical issuer or Primary session. */
export function createSyntheticCanonicalSourceBinding(raw: unknown) {
  const input = boundaryRecord(raw, ["boundary", "permit", "sourceDigest"]);
  const basis = describeSyntheticSourceReadBasis(input.boundary, input.permit);
  if (boundaryDigest(input.sourceDigest) !== basis.sourceDigest) throw new PrimaryBoundaryError("source_mismatch");
  const boundary = input.boundary as ReturnType<typeof createPrimaryReadOnlyBoundary>;
  const permit = input.permit as SyntheticSourceReadPermit;
  let closed = false;
  // Only association witnesses are registered here. The original production
  // preparedCanonicalInputs WeakSet remains the sole canonical identity issuer.
  const witnesses = new WeakMap<object, { canonical: ContextEngineShadowCanonicalInput; state: string; sourceSnapshot: SyntheticReadSnapshot }>();
  function sourceBasis() {
    if (closed) throw new SyntheticCanonicalBindingError("binding_closed");
    const current = describeSyntheticSourceReadBasis(boundary, permit);
    if (current.sourceDigest !== basis.sourceDigest ||
        boundaryHash(JSON.stringify(current.files.map(({ path, bytes: size, digest }) => ({ path, bytes: size, digest })))) !== basis.sourceDigest) {
      throw new PrimaryBoundaryError("source_mismatch");
    }
    return current;
  }
  function sourceFile(path: string, bytes: number, digest: string) {
    const file = boundary.readSource(permit, boundaryPath(path));
    if (!file || file.path !== path || file.bytes !== bytes || Buffer.byteLength(file.content, "utf8") !== bytes ||
        file.digest !== digest || boundaryHash(file.content) !== digest) throw new PrimaryBoundaryError("source_mismatch");
    return file;
  }
  function mapping(canonical: ContextEngineShadowCanonicalInput, snapshot: SyntheticReadSnapshot, verifyBytes = true) {
    const current = sourceBasis(), inventory = canonical.inventory, metadata = canonical.snapshot;
    if (inventory.truncated || inventory.totalFiles !== current.files.length || inventory.scannedFiles !== current.files.length ||
        inventory.files.length !== current.files.length || metadata.files.length !== current.files.length ||
        snapshot.files.length !== current.files.length || snapshot.sourceDigest !== current.sourceDigest || metadata.truncation.truncated ||
        metadata.source !== "legacy_inventory_adapter" || metadata.metadata.fingerprintKind !== "metadata_derived") {
      throw new SyntheticCanonicalBindingError("mapping_mismatch");
    }
    const inventoryByPath = new Map(inventory.files.map((file) => [boundaryPath(file.path), file]));
    const metadataByPath = new Map(metadata.files.map((file) => [boundaryPath(file.normalizedPath), file]));
    const sourceByPath = new Map(snapshot.files.map((file) => [boundaryPath(file.path), file]));
    if ([inventoryByPath, metadataByPath, sourceByPath].some((index) => index.size !== current.files.length) ||
        new Set(inventory.files.map((file) => file.path.toLowerCase())).size !== current.files.length) {
      throw new SyntheticCanonicalBindingError("mapping_mismatch");
    }
    return Object.freeze(current.files.map((file) => {
      // Preparation/full verification rehash bytes. Transport admission checks the
      // sealed association first; prohibited/cancelled reads must not re-read bytes.
      if (verifyBytes) sourceFile(file.path, file.bytes, file.digest);
      const row = inventoryByPath.get(file.path), canonicalFile = metadataByPath.get(file.path), source = sourceByPath.get(file.path);
      if (!row || !canonicalFile || !source || row.sizeBytes !== file.bytes || canonicalFile.sizeBytes !== file.bytes || source.sizeBytes !== file.bytes ||
          row.name !== file.path.split("/").at(-1) || canonicalFile.path !== file.path || canonicalFile.snapshotId !== metadata.id ||
          source.normalizedPath !== file.path || source.snapshotId !== snapshot.id || source.contentFingerprint !== file.digest ||
          !canonicalFile.contentFingerprint.startsWith("metadata-sha256:")) throw new SyntheticCanonicalBindingError("mapping_mismatch");
      return Object.freeze({ path: file.path, bytes: file.bytes, byteDigest: file.digest, metadataFingerprint: canonicalFile.contentFingerprint,
        sourceFileId: source.id, canonicalFileId: canonicalFile.id });
    }));
  }
  function verifyWitness(canonical: unknown, witness: unknown, verifyBytes: boolean) {
    sourceBasis();
    const record = witnesses.get(witness as object);
    if (!record) throw new PrimaryBoundaryError("capability_rejected");
    const state = canonicalState(canonical as ContextEngineShadowCanonicalInput);
    if (canonical !== record.canonical) throw new SyntheticCanonicalBindingError("provenance_unavailable");
    if (state !== record.state) throw new SyntheticCanonicalBindingError("canonical_changed");
    const issued = witness as SyntheticCanonicalSourceWitness;
    if (JSON.stringify(mapping(record.canonical, record.sourceSnapshot, verifyBytes)) !== JSON.stringify(issued.files)) {
      throw new SyntheticCanonicalBindingError("mapping_mismatch");
    }
    return record;
  }
  return Object.freeze({
    prepare(rawRequest: unknown): Readonly<{ canonical: ContextEngineShadowCanonicalInput; witness: SyntheticCanonicalSourceWitness }> {
      const request = captureData(boundaryRecord(rawRequest, ["normalizedTask", "clarificationBasis", "structuredTargets", "protectedScopes", "executionBasis", "createdAt"])) as SyntheticCanonicalPreparationRequest;
      const current = sourceBasis();
      // Lexical fixture root only: no path is opened, created or scanned. Neither
      // this inventory nor the production metadata snapshot is a scanner result.
      const root = `/__synthetic_canonical_only__/${current.sourceDigest.slice(7)}`;
      const inventory: PrepareContextEngineShadowInput["inventory"] = { rootPath: root, totalFiles: current.files.length, scannedFiles: current.files.length,
        truncated: false, notes: ["Synthetic source fixture; scanner metadata unavailable."],
        files: current.files.map((file) => ({ path: file.path, name: file.path.split("/").at(-1)!, extension: `.${file.path.split(".").at(-1)!}`,
          kind: "unknown", role: "unknown", imports: [], exports: [], symbols: [], textHints: [],
          sizeBytes: file.bytes, depth: file.path.split("/").length - 1, canReadText: true, isLikelyGenerated: false,
          contentPreview: sourceFile(file.path, file.bytes, file.digest).content,
        })),
      };
      const canonical = prepareContextEngineShadowInput({ ...request, projectId: `synthetic-${current.sourceDigest.slice(7)}`, projectRoot: root, inventory });
      const state = canonicalState(canonical);
      const sourceSnapshot = createPrimarySyntheticRepositoryPorts({ boundary, permit, sourceDigest: current.sourceDigest,
        negativeConstraints: canonical.negativeConstraints }).snapshot;
      const witness: SyntheticCanonicalSourceWitness = Object.freeze({ profileId: SYNTHETIC_CANONICAL_BINDING_PROFILE,
        provenance: "authenticated_synthetic_bytes_to_owned_inventory", executionAuthority: "none", metadataIsByteSeal: false,
        sourceDigest: current.sourceDigest, sourceSnapshotId: sourceSnapshot.id, canonicalSnapshotId: canonical.snapshot.id,
        canonicalStateDigest: state, files: mapping(canonical, sourceSnapshot),
      });
      witnesses.set(witness, { canonical, state, sourceSnapshot });
      return Object.freeze({ canonical, witness });
    },
    verify(rawVerification: unknown): SyntheticCanonicalSourceWitness {
      sourceBasis();
      const supplied = boundaryRecord(rawVerification, ["witness", "canonical", "boundary", "permit", "sourceDigest"]);
      const record = witnesses.get(supplied.witness as object);
      if (!record) throw new PrimaryBoundaryError("capability_rejected");
      if (supplied.boundary !== boundary || supplied.permit !== permit || boundaryDigest(supplied.sourceDigest) !== basis.sourceDigest) {
        throw new PrimaryBoundaryError("source_mismatch");
      }
      verifyWitness(supplied.canonical, supplied.witness, true);
      return supplied.witness as SyntheticCanonicalSourceWitness;
    },
    createRepositoryView(rawView: unknown): Readonly<SyntheticCanonicalRepositoryView> {
      sourceBasis();
      const supplied = boundaryRecord(rawView, ["canonical", "witness"]);
      const record = verifyWitness(supplied.canonical, supplied.witness, false);
      const canonical = record.canonical, witness = supplied.witness as SyntheticCanonicalSourceWitness;
      const ports = createPrimarySyntheticRepositoryPorts({ boundary, permit, sourceDigest: basis.sourceDigest,
        negativeConstraints: canonical.negativeConstraints });
      if (JSON.stringify(ports.snapshot) !== JSON.stringify(record.sourceSnapshot)) throw new SyntheticCanonicalBindingError("mapping_mismatch");
      let cancelled = false;
      function active() {
        // This check MUST precede sourceBasis, witness verification and S1 calls.
        if (closed) throw new SyntheticCanonicalBindingError("binding_closed");
        if (cancelled) throw new SyntheticCanonicalBindingError("binding_cancelled");
      }
      function current() { active(); verifyWitness(canonical, witness, false); }
      function mismatch(): never { throw new SyntheticCanonicalBindingError("mapping_mismatch"); }
      function failure(request: ReadFileRequest, reason: RepositoryReadFailure["reason"]): RepositoryReadFailure {
        return Object.freeze({ status: "failure", snapshotId: request.snapshotId, fileId: request.fileId, path: request.path,
          reason, message: `Repository read failed: ${reason}.` });
      }
      async function read(rawRequest: unknown, range: boolean): Promise<RepositoryReadResult> {
        current();
        const value = boundaryRecord(rawRequest, range
          ? ["snapshotId", "fileId", "path", "expectedFingerprint", "maxBytes", "startLine", "endLine"]
          : ["snapshotId", "fileId", "path", "expectedFingerprint", "maxBytes"]);
        if ([value.snapshotId, value.fileId, value.path, value.expectedFingerprint].some((field) => typeof field !== "string") ||
            typeof value.maxBytes !== "number" || (range && (typeof value.startLine !== "number" || typeof value.endLine !== "number"))) {
          throw new PrimaryBoundaryError("invalid_input");
        }
        boundaryPath(value.path);
        const request = value as unknown as ReadFileRequest | ReadRangeRequest;
        const row = witness.files.find((file) => file.canonicalFileId === request.fileId);
        if (!row) return failure(request, "not_found");
        if (request.snapshotId !== canonical.snapshot.id || request.path !== row.path || request.expectedFingerprint !== row.metadataFingerprint) {
          return failure(request, "fingerprint_mismatch");
        }
        const descriptor = canonical.snapshot.files.find((file) => file.id === row.canonicalFileId)!;
        if (!descriptor.readable || descriptor.generated || descriptor.secretRisk !== "none" ||
            pathMatchesNegativeConstraints(row.path, canonical.negativeConstraints)) return failure(request, "restricted");
        const sourceRequest: ReadFileRequest = { snapshotId: witness.sourceSnapshotId, fileId: row.sourceFileId,
          path: row.path, expectedFingerprint: row.byteDigest, maxBytes: request.maxBytes };
        const rawResult = range
          ? await ports.reader.readRange({ ...sourceRequest, startLine: (request as ReadRangeRequest).startLine, endLine: (request as ReadRangeRequest).endLine })
          : await ports.reader.readFile(sourceRequest);
        current(); // Cancellation/closure/canonical mutation during await vetoes publication.
        const result = transportRecord(rawResult, ["status", "snapshotId", "fileId", "path"],
          ["reason", "message", "retryable", "content", "contentFingerprint", "bytesRead", "startLine", "endLine"]);
        if (result.snapshotId !== sourceRequest.snapshotId || result.fileId !== sourceRequest.fileId || result.path !== row.path) mismatch();
        if (result.status === "failure") {
          transportRecord(rawResult, ["status", "snapshotId", "fileId", "path", "reason", "message"], ["retryable"]);
          const reasons: readonly RepositoryReadFailure["reason"][] = ["not_found", "unreadable", "binary", "restricted", "fingerprint_mismatch", "range_invalid", "byte_limit"];
          if (typeof result.reason !== "string" || !reasons.includes(result.reason as RepositoryReadFailure["reason"])) mismatch();
          if (result.message !== `Repository read failed: ${result.reason}.` ||
              (result.retryable !== undefined && typeof result.retryable !== "boolean")) mismatch();
          return Object.freeze({ ...failure(request, result.reason as RepositoryReadFailure["reason"]),
            ...(result.retryable === undefined ? {} : { retryable: result.retryable as boolean }) });
        }
        transportRecord(rawResult, ["status", "snapshotId", "fileId", "path", "content", "contentFingerprint", "bytesRead", "startLine", "endLine"]);
        if (result.status !== "success" || result.contentFingerprint !== row.byteDigest) mismatch();
        // Byte provenance is re-established only AFTER the access/lifecycle gates.
        // S1 independently hashes the full file even when returning a range.
        const original = sourceFile(row.path, row.bytes, row.byteDigest);
        // Match S1's UTF-8 decoding (including BOM handling) without confusing
        // decoded text length with the original authenticated byte count.
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(original.content, "utf8"));
        const lines = decoded.split(/\r\n|\n|\r/u);
        const startLine = range ? (request as ReadRangeRequest).startLine : 1;
        const endLine = range ? (request as ReadRangeRequest).endLine : lines.length;
        const content = range ? lines.slice(startLine - 1, endLine).join("\n") : decoded;
        const bytesRead = range ? Buffer.byteLength(content, "utf8") : original.bytes;
        // The 16-MiB ceiling is S1's existing per-request limit, not a CE2 budget.
        if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine || endLine > lines.length ||
            !Number.isSafeInteger(request.maxBytes) || request.maxBytes < row.bytes || request.maxBytes > 16 * 1024 * 1024 ||
            result.content !== content || result.startLine !== startLine || result.endLine !== endLine ||
            result.bytesRead !== bytesRead || bytesRead > request.maxBytes) mismatch();
        return Object.freeze({ status: "success", snapshotId: canonical.snapshot.id, fileId: descriptor.id, path: descriptor.normalizedPath,
          content, contentFingerprint: descriptor.contentFingerprint, bytesRead: result.bytesRead as number, startLine, endLine });
      }
      async function search(rawQuery: unknown, operation: keyof RepositorySearchPort): Promise<SearchResult[]> {
        current();
        const query = boundaryRecord(rawQuery, ["snapshotId", "query", "limit"]);
        if (typeof query.snapshotId !== "string" || typeof query.query !== "string" || typeof query.limit !== "number") throw new PrimaryBoundaryError("invalid_input");
        if (query.snapshotId !== canonical.snapshot.id) throw new PrimaryBoundaryError("source_mismatch");
        const results = await ports.search[operation]({ snapshotId: witness.sourceSnapshotId, query: query.query, limit: query.limit });
        current();
        if (!Array.isArray(results) || Object.getPrototypeOf(results) !== Array.prototype ||
            Reflect.ownKeys(results).length !== results.length + 1 || results.length > witness.files.length ||
            results.length > (Number.isSafeInteger(query.limit) && query.limit > 0 ? query.limit : 0)) mismatch();
        const translated: SearchResult[] = [];
        for (let index = 0; index < results.length; index += 1) {
          const field = Object.getOwnPropertyDescriptor(results, String(index));
          if (!field || !("value" in field) || !field.enumerable) mismatch();
          const result = transportRecord(field.value, ["kind", "snapshotId", "path"], ["entityId", "source"]);
          const row = witness.files.find((file) => file.path === result.path);
          if (result.kind !== "lead" || result.snapshotId !== witness.sourceSnapshotId || !row ||
              (result.entityId !== undefined && result.entityId !== row.sourceFileId) ||
              pathMatchesNegativeConstraints(row.path, canonical.negativeConstraints)) mismatch();
          let source: SourceSpan | undefined;
          if (result.source !== undefined) {
            const span = transportRecord(result.source, ["kind", "snapshotId", "fileId", "path", "startLine", "startColumn", "endLine", "endColumn", "contentFingerprint"], ["excerptHash"]);
            try { assertSourceSpanEvaluationConsistency({ span: span as unknown as SourceSpan, snapshotId: witness.sourceSnapshotId }); }
            catch { mismatch(); }
            if (span.fileId !== row.sourceFileId || span.path !== row.path || span.contentFingerprint !== row.byteDigest) mismatch();
            source = { ...(span as unknown as SourceSpan), snapshotId: canonical.snapshot.id,
              fileId: row.canonicalFileId, contentFingerprint: row.metadataFingerprint };
          }
          // Keep original ordering, optionality, spans and coordinates; never add leads.
          translated.push({ kind: "lead", snapshotId: canonical.snapshot.id, path: row.path,
            ...(result.entityId === undefined ? {} : { entityId: row.canonicalFileId }), ...(source === undefined ? {} : { source }) });
        }
        return translated;
      }
      const reader: RepositoryReaderPort = Object.freeze({
        readFile(request: ReadFileRequest) { return read(request, false); },
        readRange(request: ReadRangeRequest) { return read(request, true); },
      });
      const searchPort = Object.freeze<RepositorySearchPort>({
        searchPaths(query) { return search(query, "searchPaths"); },
        searchText(query) { return search(query, "searchText"); },
        searchSymbols(query) { return search(query, "searchSymbols"); },
      });
      return Object.freeze<SyntheticCanonicalRepositoryView>({ reader, search: searchPort, searchCoverage: ports.searchCoverage, executionAuthority: "none",
        cancel() { cancelled = true; ports.cancel(); } });
    },
    close() { closed = true; }, // Revokes association only, never B1 read authority.
  });
}
