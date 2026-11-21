import { createHash } from "node:crypto";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import path from "node:path";
import { adaptLegacyInventoryToRepositorySnapshot } from "../adapters/legacyInventory/legacyInventorySnapshotAdapter.js";
import { createLiveRepositorySearch } from "../adapters/liveShadow/liveRepositorySearch.js";
import type { ProjectInventory } from "../../scanner/projectInventoryScanner.js";
import type { RepositoryReaderPort, ReadFileRequest, RepositoryReadFailure, InvestigationCancellationPort } from "../ports/index.js";

const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const requireSource = (ok: boolean, reason: string): void => { if (!ok) throw new Error(reason); };
const identity = (s: BigIntStats) => ({ device: s.dev.toString(), inode: s.ino.toString(), bytes: s.size.toString(), mtimeNs: s.mtimeNs.toString(), ctimeNs: s.ctimeNs.toString() });
const sameStat = (a: BigIntStats, b: BigIntStats) => JSON.stringify(identity(a)) === JSON.stringify(identity(b));

/** Pilot-only one-file physical source bridge. The Windows pilot controller
 * must retain non-reparse native handles denying write/delete on the path
 * chain, BEFORE this function opens its own read-only handle. Node lstat and
 * realpath checks alone are not claimed to close the initial-open race.
 * No file bodies, expected semantics or caller-provided facts supply reads. */
export async function openScopedRealSource(options: {
  root: string; relativePath: string; expectedByteSha256: string; expectedNativeFileId: string;
  cancellation: InvestigationCancellationPort; signal: AbortSignal; nowIso: () => string;
}) {
  const root = path.resolve(options.root), relative = options.relativePath;
  requireSource(relative === path.posix.normalize(relative) && !path.isAbsolute(relative) &&
    !/[\\:%?#\p{Cc}]/u.test(relative) && relative.split("/").every((part) => !!part && part !== "." && part !== ".."), "real_source_path_restricted");
  const absolute = path.resolve(root, relative);
  requireSource(absolute.startsWith(root + path.sep) && /^[a-f0-9]{64}$/u.test(options.expectedByteSha256) && /^\d+$/u.test(options.expectedNativeFileId), "real_source_identity_required");
  const pathNodes: { path: string; stat: BigIntStats }[] = [];
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep)) {
    current = path.join(current, part); const stat = await lstat(current, { bigint: true });
    requireSource(!stat.isSymbolicLink() && (current === absolute ? stat.isFile() : stat.isDirectory()), "real_source_link_or_shape");
    requireSource((await realpath(current)).toLowerCase() === current.toLowerCase(), "real_source_resolved_path_changed");
    pathNodes.push({ path: current, stat });
  }
  let handle: FileHandle | undefined = await open(absolute, "r"), closed = false;
  try {
    const original = await handle.stat({ bigint: true });
    requireSource(original.isFile() && original.ino.toString() === options.expectedNativeFileId && original.size > 0n && original.size <= 32768n &&
      sameStat(original, pathNodes[pathNodes.length - 1]!.stat), "real_source_handle_identity");
    const physicalReads: { phase: string; bytes: number; sha256: string }[] = [];
    let digest: string | undefined;
    const active = () => requireSource(!closed && !options.signal.aborted && !options.cancellation.isCancellationRequested(), "real_source_closed_or_cancelled");
    const check = async () => {
      active(); requireSource(!!handle && sameStat(await handle!.stat({ bigint: true }), original), "real_source_handle_changed");
      for (const node of pathNodes) {
        const stat = await lstat(node.path, { bigint: true });
        // Directory timestamps may change for unrelated children; only the
        // locked directory's identity/type is relevant, not child activity.
        requireSource(!stat.isSymbolicLink() && stat.dev === node.stat.dev && stat.ino === node.stat.ino &&
          (node.path === absolute ? sameStat(stat, original) : stat.isDirectory()), "real_source_path_identity_changed");
        requireSource((await realpath(node.path)).toLowerCase() === node.path.toLowerCase(), "real_source_path_redirected");
      }
    };
    const physical = async (phase: string) => {
      await check(); const bytes = Buffer.alloc(Number(original.size));
      const read = await handle!.read(bytes, 0, bytes.length, 0);
      requireSource(read.bytesRead === bytes.length, "real_source_short_read"); await check();
      const actual = sha(bytes); requireSource(actual === options.expectedByteSha256 && (!digest || actual === digest), "real_source_bytes_changed");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      requireSource(Buffer.from(text, "utf8").equals(bytes), "real_source_utf8_roundtrip");
      physicalReads.push({ phase, bytes: bytes.length, sha256: actual }); return text;
    };
    const observed = await physical("snapshot_issuance"); digest = sha(observed);
    // Generic source-derived metadata, never task-selected words/values. It is
    // a search clue only; actual AST facts and admission remain in Runner.
    const textHints = [...new Set(observed.match(/[A-Za-z_$][A-Za-z0-9_$]{2,63}/gu) ?? [])].slice(0, 96);
    const inventory: ProjectInventory = { rootPath: root, totalFiles: 1, scannedFiles: 1, truncated: false,
      notes: ["Explicitly authorized one-file physical subset; no whole-repository scan or uniqueness claim"], files: [{
        path: relative, name: path.posix.basename(relative), extension: path.posix.extname(relative), kind: "source", role: "unknown",
        imports: [], exports: [], symbols: [], textHints, sizeBytes: Number(original.size), depth: relative.split("/").length - 1,
        canReadText: true, isLikelyGenerated: false,
        contentPreview: observed.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/\/\/.*$/gmu, " ").replace(/\s+/gu, " ").trim().slice(0, 360),
      }] };
    const snapshot = adaptLegacyInventoryToRepositorySnapshot({ inventory, projectId: `physical-subset-${sha(root).slice(0, 20)}`,
      rootUri: `repository://physical-subset/${sha(root).slice(0, 20)}`, createdAt: options.nowIso(), maxFiles: 1 });
    const descriptor = snapshot.files[0]!;
    requireSource(snapshot.files.length === 1 && descriptor.normalizedPath === relative && descriptor.readable && descriptor.secretRisk === "none", "real_source_snapshot_rejected");
    const refusals: string[] = [], runnerReads: { operationRequest: ReadFileRequest; bytes: number; sha256: string }[] = [];
    const refuse = (query: ReadFileRequest, reason: RepositoryReadFailure["reason"]): RepositoryReadFailure => {
      if (refusals.length < 20) refusals.push(reason);
      return { status: "failure", snapshotId: query.snapshotId, fileId: query.fileId, path: query.path, reason, message: "Scoped physical source refused the request." };
    };
    const reader: RepositoryReaderPort = {
      async readFile(query) {
        active();
        if (query.path !== relative || query.snapshotId !== snapshot.id || query.fileId !== descriptor.id) return refuse(query, "restricted");
        if (query.expectedFingerprint !== descriptor.contentFingerprint) return refuse(query, "fingerprint_mismatch");
        if (!Number.isSafeInteger(query.maxBytes) || query.maxBytes < Number(original.size) || query.maxBytes > 512000) return refuse(query, "byte_limit");
        const content = await physical("runner_read_file");
        runnerReads.push({ operationRequest: { ...query }, bytes: Buffer.byteLength(content), sha256: sha(content) });
        return { status: "success", snapshotId: snapshot.id, fileId: descriptor.id, path: relative, content,
          contentFingerprint: descriptor.contentFingerprint, bytesRead: Buffer.byteLength(content), startLine: 1, endLine: content.split(/\r\n|\n|\r/u).length };
      },
      async readRange(query) { active(); return refuse(query, "restricted"); },
    };
    const search = createLiveRepositorySearch({ inventory, snapshot, negativeConstraints: [], cancellation: options.cancellation, abortSignal: options.signal });
    return { snapshot, reader, search,
      async verifyBytes() { return physical("post_request_verification"); },
      audit() { return { scope: "explicit_single_file_subset", issuer: "adaptLegacyInventoryToRepositorySnapshot", identity: identity(original),
        byteSha256: digest, physicalReads: [...physicalReads], runnerReads: [...runnerReads], refusals: [...refusals], closed,
        guard: "External Windows native non-reparse path-chain handles deny write/delete; own retained read-only data handle" }; },
      async close() { if (!closed) { closed = true; const closing = handle; handle = undefined; await closing?.close(); } },
    };
  } catch (error) { await handle?.close(); handle = undefined; throw error; }
}
