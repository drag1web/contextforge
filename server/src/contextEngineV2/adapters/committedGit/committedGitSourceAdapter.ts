import path from "node:path";
import { adaptLegacyInventoryToRepositorySnapshot } from "../legacyInventory/legacyInventorySnapshotAdapter.js";
import { createLiveRepositorySearch } from "../liveShadow/liveRepositorySearch.js";
import type { ProjectInventory } from "../../../scanner/projectInventoryScanner.js";
import type { RepositorySnapshot } from "../../contracts/index.js";
import type { ReadFileRequest, RepositoryReadFailure, RepositoryReaderPort, RepositorySearchPort } from "../../ports/index.js";
import {
  CommittedSourceError, assertActive, loadCommittedGitSource, requireSource, sourceSha256,
  type AuditedGitExecutable, type CommittedGitRequest, type CommittedGitSelection, type GitProcessAudit,
} from "./committedGitObjects.js";

export interface InternalCommittedSourceBinding { readonly scope: "internal_committed_selection" }
export interface CommittedSourceOrigin {
  readonly profile: "committed_git_source/1";
  readonly repositoryId: string;
  readonly commitOid: string;
  readonly treeOid: string;
  readonly blobOid: string;
  readonly path: string;
  readonly sourceBytes: number;
  readonly sourceSha256: string;
  readonly worktreeFreshness: "not_claimed";
  readonly scope: "one_selected_committed_source_file";
}
export interface CommittedGitSourceLease {
  readonly snapshot: RepositorySnapshot;
  readonly origin: Readonly<CommittedSourceOrigin>;
  readonly identifierHints: readonly string[];
  readonly reader: RepositoryReaderPort;
  readonly search: RepositorySearchPort;
  readExact(): Buffer;
  close(): void;
  audit(): Readonly<{ closed: boolean; reads: number; retainedSource: boolean }>;
}
export interface CommittedGitSourceAdapterOptions {
  readonly gitExecutable: AuditedGitExecutable;
  /** Trusted backend injection seam, NOT a production authorization issuer.
   * A future application owner must authenticate project/root consent BEFORE
   * this callback. Never wire it to renderer-supplied roots or revision DTOs.
   * Qualification supplies an explicitly trusted offline fixture selector. */
  readonly selectSource: (requestId: string) => CommittedGitSelection;
}

/** General navigation metadata only. Order is source order, never task-ranked. */
export function committedSourceIdentifierHints(text: string): string[] {
  return [...new Set(text.match(/[A-Za-z_$][A-Za-z0-9_$]{2,63}/gu) ?? [])].slice(0, 512);
}

export function createCommittedGitSourceAdapter(options: CommittedGitSourceAdapterOptions) {
  const executable = Object.freeze({ ...options.gitExecutable });
  const bindings = new WeakMap<InternalCommittedSourceBinding, { request: CommittedGitRequest; selection: CommittedGitSelection }>();
  const processAudit: GitProcessAudit = { opened: 0, closed: 0, active: 0, records: [] };
  let bound = 0, acquired = 0, released = 0;
  return Object.freeze({
    bind(request: CommittedGitRequest): InternalCommittedSourceBinding {
      requireSource(typeof request.requestId === "string" && request.requestId.length > 0 && request.requestId.length <= 128 &&
        request.signal instanceof AbortSignal && Number.isFinite(request.deadlineMonotonicMs) &&
        request.deadlineMonotonicMs <= performance.now() + 30000 && Number.isSafeInteger(request.maxSourceBytes) &&
        request.maxSourceBytes > 0 && request.maxSourceBytes <= 512000 &&
        Number.isSafeInteger(request.maxReads ?? 8) && (request.maxReads ?? 8) >= 1 && (request.maxReads ?? 8) <= 8, "invalid_selection");
      assertActive(request);
      const selection = Object.freeze({ ...options.selectSource(request.requestId) });
      assertActive(request);
      const binding: InternalCommittedSourceBinding = Object.freeze({ scope: "internal_committed_selection" });
      bindings.set(binding, { request: Object.freeze({ ...request }), selection }); bound++; return binding;
    },
    async open(binding: InternalCommittedSourceBinding): Promise<CommittedGitSourceLease> {
      const issued = bindings.get(binding);
      requireSource(issued, "unauthorized_binding");
      bindings.delete(binding); // One attempt per issued request selection, including failure.
      const { request, selection } = issued;
      try {
        const loaded = await loadCommittedGitSource(selection, request, executable, processAudit);
        assertActive(request);
        let retained: string | undefined = loaded.text, closed = false, reads = 0;
        const hints = committedSourceIdentifierHints(loaded.text);
        const inventory: ProjectInventory = { rootPath: selection.repositoryRoot, totalFiles: 1, scannedFiles: 1, truncated: false,
          notes: ["One selected committed Git entry; not a live scan or whole repository coverage"], files: [{
            path: selection.relativePath, name: path.posix.basename(selection.relativePath), extension: path.posix.extname(selection.relativePath),
            kind: "source", role: "unknown", imports: [], exports: [], symbols: [], textHints: hints,
            contentPreview: loaded.text, sizeBytes: loaded.sourceBytes, depth: selection.relativePath.split("/").length - 1,
            canReadText: true, isLikelyGenerated: false,
          }] };
        const identity = sourceSha256(`${selection.repositoryId}\0${selection.commitOid}\0${selection.treeOid}\0${loaded.blobOid}`);
        const internalSnapshot = adaptLegacyInventoryToRepositorySnapshot({ inventory, projectId: `committed-${identity}`,
          rootUri: `repository://committed/${identity}`, createdAt: new Date().toISOString(), maxFiles: 1 });
        const descriptor = internalSnapshot.files[0]!;
        requireSource(internalSnapshot.files.length === 1 && descriptor.readable && !descriptor.generated && descriptor.secretRisk === "none", "unsupported_content");
        const origin: CommittedSourceOrigin = Object.freeze({ profile: "committed_git_source/1", repositoryId: selection.repositoryId,
          commitOid: selection.commitOid, treeOid: selection.treeOid, blobOid: loaded.blobOid, path: selection.relativePath,
          sourceBytes: loaded.sourceBytes, sourceSha256: loaded.sourceSha256, worktreeFreshness: "not_claimed", scope: "one_selected_committed_source_file" });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const close = () => {
          if (closed) return;
          closed = true; retained = undefined; inventory.files.length = 0;
          request.signal.removeEventListener("abort", close); clearTimeout(timer); released++;
        };
        const active = () => {
          if (request.signal.aborted) { close(); throw new CommittedSourceError("cancelled"); }
          if (performance.now() >= request.deadlineMonotonicMs) { close(); throw new CommittedSourceError("expired"); }
          requireSource(!closed && retained !== undefined, "closed");
        };
        const readExact = (): Buffer => {
          active(); requireSource(reads < (request.maxReads ?? 8), "read_limit");
          // Fresh byte copies only. No writable alias to the retained version.
          const current = retained; requireSource(current !== undefined, "closed");
          const bytes = Buffer.from(current, "utf8");
          requireSource(bytes.length === origin.sourceBytes && sourceSha256(bytes) === origin.sourceSha256, "invalid_identity");
          active(); reads++; return bytes;
        };
        const fail = (q: ReadFileRequest, reason: RepositoryReadFailure["reason"]): RepositoryReadFailure => ({
          status: "failure", snapshotId: q.snapshotId, fileId: q.fileId, path: q.path, reason, message: "Committed source read refused." });
        const reader: RepositoryReaderPort = {
          async readFile(q) {
            try {
              active();
              if (q.snapshotId !== internalSnapshot.id || q.fileId !== descriptor.id || q.path !== descriptor.normalizedPath ||
                q.expectedFingerprint !== descriptor.contentFingerprint) return fail(q, "fingerprint_mismatch");
              if (!Number.isSafeInteger(q.maxBytes) || q.maxBytes < origin.sourceBytes || q.maxBytes > 512000) return fail(q, "byte_limit");
              const content = readExact().toString("utf8");
              await Promise.resolve(); active(); // Refuse cancellation before async delivery.
              return { status: "success", snapshotId: internalSnapshot.id, fileId: descriptor.id, path: descriptor.normalizedPath,
                content, contentFingerprint: descriptor.contentFingerprint, bytesRead: origin.sourceBytes,
                startLine: 1, endLine: content.split(/\r\n|\n|\r/u).length };
            } catch { return fail(q, "restricted"); }
          },
          async readRange(q) { return fail(q, "restricted"); }, // Whole-source custody only in this slice.
        };
        const originalSearch = createLiveRepositorySearch({ inventory, snapshot: internalSnapshot, negativeConstraints: [],
          cancellation: { isCancellationRequested: () => {
            try { active(); return false; } catch { return true; }
          } }, abortSignal: request.signal });
        const search: RepositorySearchPort = {
          async searchPaths(q) { const result = await originalSearch.searchPaths(q); try { active(); return result; } catch { return []; } },
          async searchText(q) { const result = await originalSearch.searchText(q); try { active(); return result; } catch { return []; } },
          async searchSymbols(q) { const result = await originalSearch.searchSymbols(q); try { active(); return result; } catch { return []; } },
        };
        request.signal.addEventListener("abort", close, { once: true });
        timer = setTimeout(close, Math.max(1, request.deadlineMonotonicMs - performance.now())); timer.unref();
        acquired++;
        try { active(); } catch (e) { close(); throw e; }
        return Object.freeze({ snapshot: structuredClone(internalSnapshot), origin, identifierHints: Object.freeze([...hints]), reader, search,
          readExact, close, audit: () => Object.freeze({ closed, reads, retainedSource: retained !== undefined }) });
      } catch (error) {
        if (error instanceof CommittedSourceError) throw error;
        throw new CommittedSourceError("git_failed");
      }
    },
    audit() { return structuredClone({ bound, acquired, released, processes: processAudit }); },
  });
}
