import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { isProxy } from "node:util/types";
import type { Dirent, Stats } from "node:fs";

// Bounded trusted-local acquisition, not a hostile-filesystem sandbox or an
// execution authorization service. Project/task pins belong in the pilot only.
const MAX_FILES = 64, MAX_ENTRIES = 256, MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024, MAX_MANIFEST_BYTES = 128 * 1024;
export class QualifiedInMemorySourceError extends Error {
  readonly code = "qualified_repository_source_invalid";
  constructor() { super("qualified_repository_source_invalid"); this.name = "QualifiedInMemorySourceError"; }
}
function invalid(): never { throw new QualifiedInMemorySourceError(); }
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const blobId = (bytes: Uint8Array) => createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
const samePath = (a: string, b: string) => process.platform === "win32"
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
function relative(value: string, allowRoot = false): string {
  if (value === "" && allowRoot) return value;
  if (!value || /[\\:\x00-\x1f*?"<>|]/u.test(value) || value.startsWith("/") ||
      value.split("/").some((p) => !p || p === "." || p === ".." || /[. ]$/u.test(p) ||
        /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(p))) invalid();
  return value;
}
function plain(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || isProxy(value) || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) invalid();
  for (const d of Object.values(Object.getOwnPropertyDescriptors(value))) if (!("value" in d)) invalid();
  return value as Record<string, unknown>;
}
export interface QualifiedRepositoryExpectation {
  repository: string; commit: string; tree: string; manifestSha256: string;
  fileSetIdentitySha256: string; fileCount: number; totalBytes: number;
}
interface FileIdentity { path: string; gitMode: string; sizeBytes: number; gitBlobSha1: string; sha256: string }
export type QualifiedDirectoryEntry = Readonly<Pick<Dirent, "name" | "isFile" | "isDirectory">>;
export interface QualifiedInMemoryRepositorySource {
  readonly rootPath: string;
  readonly identity: Readonly<QualifiedRepositoryExpectation>;
  close(): void;
}
interface State {
  root: string; closed: boolean; signal?: AbortSignal;
  bytes: Map<string, Buffer>; directories: Map<string, readonly QualifiedDirectoryEntry[]>;
}
const issued = new WeakMap<QualifiedInMemoryRepositorySource, State>();
function stateOf(source: QualifiedInMemoryRepositorySource): State {
  const state = issued.get(source);
  if (!state || state.closed || state.signal?.aborted) invalid();
  return state;
}
export function assertQualifiedInMemoryRepositorySource(source: QualifiedInMemoryRepositorySource, root: string): void {
  if (!samePath(stateOf(source).root, root)) invalid();
}
export function qualifiedSourceDirectoryEntries(source: QualifiedInMemoryRepositorySource, directory: string): readonly QualifiedDirectoryEntry[] {
  const entries = stateOf(source).directories.get(relative(directory, true));
  if (!entries) invalid();
  return entries;
}
export function qualifiedSourceFileSize(source: QualifiedInMemoryRepositorySource, file: string): number {
  const bytes = stateOf(source).bytes.get(relative(file));
  if (!bytes) invalid();
  return bytes.length;
}
export function qualifiedSourceBytes(source: QualifiedInMemoryRepositorySource, file: string, maxBytes = MAX_FILE_BYTES): Buffer {
  const bytes = stateOf(source).bytes.get(relative(file));
  if (!bytes || !Number.isSafeInteger(maxBytes) || maxBytes < bytes.length || maxBytes > 16 * 1024 * 1024) invalid();
  return Buffer.from(bytes); // Never expose the privately owned authenticated buffer.
}
function sameStat(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mode === b.mode &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}
async function checkedStat(file: string): Promise<Stats> {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || !samePath(await fs.realpath(file), file)) invalid();
  return stat;
}
async function ancestors(file: string): Promise<string[]> {
  const paths: string[] = [];
  for (let current = path.resolve(file); ; current = path.dirname(current)) {
    if (paths.length >= 32) invalid();
    await checkedStat(current); paths.push(current);
    if (path.dirname(current) === current) return paths;
  }
}
// Node's lstat does not expose all native Windows reparse attributes. This one
// fixed, bounded metadata query runs ONLY during admission, never in the view.
// It is not a supervisor: no test, application, repository code or child command
// is selected by the caller. Separate runtime permission must cover this query.
function nativeReparseCheck(paths: readonly string[]): void {
  if (process.platform !== "win32") return;
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !path.isAbsolute(systemRoot) || paths.length > MAX_ENTRIES + 64) invalid();
  const script = "$ErrorActionPreference='Stop';try{$p=ConvertFrom-Json ([Console]::In.ReadToEnd());foreach($v in $p){$i=Get-Item -LiteralPath $v -Force;if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'reparse'}};[Console]::Out.Write('qualified_metadata_ok')}catch{exit 1}";
  const input = JSON.stringify(paths).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const result = spawnSync(path.join(systemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { input, encoding: "utf8", timeout: 5000, maxBuffer: 4096, windowsHide: true,
      env: { SystemRoot: systemRoot, WINDIR: systemRoot } });
  if (result.error || result.status !== 0 || result.stdout !== "qualified_metadata_ok" || result.stderr) invalid();
}
async function boundedRead(file: string, maximum: number, signal?: AbortSignal): Promise<Buffer> {
  const active = () => { if (signal?.aborted) invalid(); };
  active();
  const before = await checkedStat(file);
  if (!before.isFile() || before.size > maximum) invalid();
  active();
  const handle = await fs.open(file, "r");
  try {
    active();
    if (!sameStat(before, await handle.stat())) invalid();
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      active();
      const read = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!read.bytesRead) invalid();
      offset += read.bytesRead;
    }
    active();
    if ((await handle.read(Buffer.alloc(1), 0, 1, offset)).bytesRead ||
        !sameStat(before, await handle.stat()) || !sameStat(before, await checkedStat(file))) invalid();
    active();
    return bytes;
  } finally { await handle.close(); }
}

/** All source bytes authenticate before an issuer-owned view is returned.
 * Expected hashes verify source DATA; they confer no Runner/Primary authority.
 * Initial physical acquisition is trusted-local: pre/post checks cannot defeat
 * every malicious concurrent Windows replacement. After admission there is NO
 * repository filesystem access through any qualified-view operation. */
export async function openQualifiedInMemoryRepositorySource(input: {
  rootPath: string; manifestPath: string; expected: QualifiedRepositoryExpectation; signal?: AbortSignal;
}): Promise<QualifiedInMemoryRepositorySource> {
  const bytes = new Map<string, Buffer>();
  try {
    const packet = plain(input);
    if (Reflect.ownKeys(packet).some((k) => typeof k !== "string" || !["rootPath", "manifestPath", "expected", "signal"].includes(k))) invalid();
    const rootInput = packet.rootPath, manifestInput = packet.manifestPath, signal = packet.signal as AbortSignal | undefined;
    if (typeof rootInput !== "string" || typeof manifestInput !== "string" ||
        (signal !== undefined && (isProxy(signal) || !(signal instanceof AbortSignal)))) invalid();
    const active = () => { if (signal?.aborted) invalid(); };
    const expected = Object.freeze({ ...plain(input.expected) }) as unknown as Readonly<QualifiedRepositoryExpectation>;
    const expectedKeys = ["repository", "commit", "tree", "manifestSha256", "fileSetIdentitySha256", "fileCount", "totalBytes"];
    if (Reflect.ownKeys(expected).length !== expectedKeys.length || Reflect.ownKeys(expected).some((k) => typeof k !== "string" || !expectedKeys.includes(k)) ||
        !path.isAbsolute(rootInput) || !path.isAbsolute(manifestInput) ||
        /^[\\/]{2}/u.test(rootInput) || /^[\\/]{2}/u.test(manifestInput) ||
        typeof expected.manifestSha256 !== "string" || typeof expected.fileSetIdentitySha256 !== "string" ||
        typeof expected.commit !== "string" || typeof expected.tree !== "string" ||
        !Number.isSafeInteger(expected.fileCount) || expected.fileCount < 1 || expected.fileCount > MAX_FILES ||
        !Number.isSafeInteger(expected.totalBytes) || expected.totalBytes < 0 || expected.totalBytes > MAX_TOTAL_BYTES ||
        !/^[0-9a-f]{64}$/u.test(expected.manifestSha256) || !/^[0-9a-f]{64}$/u.test(expected.fileSetIdentitySha256) ||
        !/^[0-9a-f]{40}$/u.test(expected.commit) || !/^[0-9a-f]{40}$/u.test(expected.tree) || typeof expected.repository !== "string") invalid();
    active();
    const root = path.resolve(rootInput), manifestPath = path.resolve(manifestInput);
    const ancestorPaths = [...new Set([...await ancestors(root), ...await ancestors(manifestPath)])];
    const manifestBytes = await boundedRead(manifestPath, MAX_MANIFEST_BYTES, signal);
    if (sha256(manifestBytes) !== expected.manifestSha256) invalid();
    const manifest = plain(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)));
    if (manifest.repository !== expected.repository || manifest.commit !== expected.commit || manifest.tree !== expected.tree ||
        manifest.fileSetIdentitySha256 !== expected.fileSetIdentitySha256 || manifest.fileCount !== expected.fileCount ||
        manifest.totalBytes !== expected.totalBytes || !samePath(String(manifest.sourceDirectory), root) || !Array.isArray(manifest.files)) invalid();
    const identities = new Map<string, FileIdentity>(), folded = new Set<string>(), allowedDirectories = new Set([""]);
    let total = 0;
    for (const raw of manifest.files) {
      const row = plain(raw);
      if (typeof row.path !== "string" || typeof row.gitMode !== "string" || typeof row.gitBlobSha1 !== "string" || typeof row.sha256 !== "string") invalid();
      const file = relative(row.path);
      if (/^(?:\.git|node_modules)(?:\/|$)|(?:^|\/)\.env(?:\.|$)/iu.test(file) || folded.has(file.toLowerCase()) ||
          !["100644", "100755"].includes(row.gitMode) || !/^[0-9a-f]{40}$/u.test(row.gitBlobSha1) || !/^[0-9a-f]{64}$/u.test(row.sha256) ||
          !Number.isSafeInteger(row.sizeBytes) || (row.sizeBytes as number) < 0 || (row.sizeBytes as number) > MAX_FILE_BYTES) invalid();
      folded.add(file.toLowerCase()); total += row.sizeBytes as number;
      identities.set(file, { path: file, gitMode: row.gitMode, sizeBytes: row.sizeBytes as number, gitBlobSha1: row.gitBlobSha1, sha256: row.sha256 });
      const parts = file.split("/");
      if (parts.length > 16) invalid();
      for (let i = 1; i < parts.length; i++) allowedDirectories.add(parts.slice(0, i).join("/"));
    }
    const ordered = [...identities.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    if (identities.size !== expected.fileCount || total !== expected.totalBytes ||
        sha256(Buffer.from(JSON.stringify(ordered), "utf8")) !== expected.fileSetIdentitySha256) invalid();
    async function inventory() {
      const stats = new Map<string, Stats>(), directories = new Map<string, readonly QualifiedDirectoryEntry[]>();
      const seen = new Set<string>();
      async function walk(directory: string): Promise<void> {
        active();
        const absolute = path.join(root, directory), stat = await checkedStat(absolute);
        if (!stat.isDirectory() || !allowedDirectories.has(directory)) invalid();
        stats.set(directory, stat);
        const entries = await fs.readdir(absolute, { withFileTypes: true });
        const captured: QualifiedDirectoryEntry[] = [];
        for (const entry of entries) {
          const file = relative(directory ? `${directory}/${entry.name}` : entry.name);
          if (seen.has(file.toLowerCase()) || seen.size >= MAX_ENTRIES || entry.isSymbolicLink()) invalid();
          seen.add(file.toLowerCase());
          const current = await checkedStat(path.join(root, file));
          const isDirectory = current.isDirectory();
          if (isDirectory !== entry.isDirectory() || current.isFile() !== entry.isFile()) invalid();
          if (isDirectory) await walk(file);
          else {
            const identity = identities.get(file);
            if (!identity || current.size !== identity.sizeBytes) invalid();
            stats.set(file, current);
          }
          captured.push(Object.freeze({ name: entry.name, isFile: () => !isDirectory, isDirectory: () => isDirectory }));
        }
        directories.set(directory, Object.freeze(captured));
      }
      await walk("");
      if (stats.size !== identities.size + allowedDirectories.size) invalid();
      return { stats, directories };
    }
    const before = await inventory();
    const nativePaths = [...new Set([...ancestorPaths, ...[...before.stats.keys()].map((p) => path.join(root, p))])];
    nativeReparseCheck(nativePaths); active();
    for (const identity of ordered) {
      active();
      const payload = await boundedRead(path.join(root, identity.path), MAX_FILE_BYTES, signal);
      if (payload.length !== identity.sizeBytes || sha256(payload) !== identity.sha256 || blobId(payload) !== identity.gitBlobSha1) invalid();
      bytes.set(identity.path, payload);
    }
    const after = await inventory();
    if (before.stats.size !== after.stats.size) invalid();
    for (const [file, stat] of before.stats) if (!after.stats.has(file) || !sameStat(stat, after.stats.get(file)!)) invalid();
    for (const [directory, entries] of before.directories) {
      if (JSON.stringify(entries.map((e) => e.name)) !== JSON.stringify(after.directories.get(directory)?.map((e) => e.name))) invalid();
    }
    await ancestors(root); await ancestors(manifestPath);
    nativeReparseCheck(nativePaths); active();
    if (sha256(await boundedRead(manifestPath, MAX_MANIFEST_BYTES, signal)) !== expected.manifestSha256) invalid();
    const state: State = { root, closed: false, signal, bytes, directories: before.directories };
    const close = () => { state.closed = true; bytes.clear(); state.directories.clear(); signal?.removeEventListener("abort", close); };
    const view = Object.freeze<QualifiedInMemoryRepositorySource>({ rootPath: root, identity: expected, close });
    issued.set(view, state); signal?.addEventListener("abort", close, { once: true });
    if (signal?.aborted) { close(); invalid(); }
    return view;
  } catch { bytes.clear(); invalid(); } // Constant outward error; never expose paths/source/OS diagnostics.
}
