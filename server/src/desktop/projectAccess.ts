import { isSecretLikePath } from "../selection/safetyPolicy.js";
import { isEnvironmentTemplateName, packageManagerForLockFile } from "../scanner/scannerFileEvidence.js";
import native from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Stats, BigIntStats, Dirent } from "node:fs";
import type { AgentsRootPin } from "./windowsAgentsDocument.js";
import { GitReadError, readGitOriginConfig, withGitReadSnapshot } from "./gitReadSnapshot.js";
import { collectDesktopGit, type DesktopGitResult } from "./gitReadService.js";

export class ProjectAccessError extends Error {
  constructor(readonly code = "project_access_denied") { super(code); this.name = "ProjectAccessError"; }
}
function denied(): never { throw new ProjectAccessError(); }
const samePath = (a: string, b: string) => process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
const rootKey = (p: string) => process.platform === "win32" ? p.toLowerCase() : p;
const identity = (s: Stats) => `${s.dev}:${s.ino}:${s.birthtimeMs}`;
const hash = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const skip = new Set([".git", "node_modules", "dist", "build", "coverage", ".next", ".cache", ".env", ".ssh", ".aws", ".azure"]);
const protectedName = /benchmark|blind[-_ ]?evaluation|real\w*pilot|^\.contextforge-validation$|^\.contextforge$|^\.codex$/iu;
const readable = /\.(?:[cm]?[jt]sx?|json|md|txt|html|css|scss|yaml|yml|toml)$/iu;
function protectedEntry(name: string, relative: string, rootLevel: boolean) {
  const lower = name.toLowerCase();
  return skip.has(lower) || protectedName.test(name) || (rootLevel && lower === "data") ||
    lower.startsWith(".env") || /(?:secret|credential|private[-_]?key)/iu.test(name) || isSecretLikePath(relative);
}
export function isProtectedProjectPath(relative: string) {
  return relative.split("/").some((name, index) => protectedEntry(name, relative, index === 0));
}
function relativePath(root: string, file: string): string {
  if (file.includes("\0") || file.split(/[\\/]/u).some(part => part === "..")) denied();
  const relative = path.relative(root, path.resolve(file));
  if (relative === "") return "";
  if (relative.startsWith("..") || path.isAbsolute(relative) || /[:\x00-\x1f]/u.test(relative) ||
      relative.split(path.sep).some(p => !p || /[. ]$/u.test(p))) denied();
  return relative;
}
async function checkedDirectory(directory: string): Promise<Stats> {
  const stat = await native.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await native.realpath(directory), directory)) denied();
  const parent = path.dirname(directory);
  if (parent !== directory) await checkedDirectory(parent);
  return stat;
}
async function noReparse(paths: string[]): Promise<void> {
  if (process.platform !== "win32") return;
  // Fixed metadata command; file paths are JSON data on stdin, never command text.
  const command = "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); $p=[Console]::In.ReadToEnd()|ConvertFrom-Json; foreach($f in $p){if([IO.File]::GetAttributes($f) -band [IO.FileAttributes]::ReparsePoint){exit 2}}";
  const executable = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await new Promise<void>((resolve, reject) => {
    const child = execFile(executable, ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: 5000, maxBuffer: 4096 }, error => error ? reject(new ProjectAccessError()) : resolve());
    child.stdin?.end(Buffer.from(JSON.stringify(paths), "utf8"));
  });
}

async function withReparseVerifier<T>(verify: (check: (paths: string[]) => Promise<void>) => Promise<T>): Promise<T> {
  if (process.platform !== "win32") return verify(async () => {});
  const script = "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); while($null -ne ($line=[Console]::ReadLine())) { foreach($f in ($line|ConvertFrom-Json)) { if([IO.File]::GetAttributes($f) -band [IO.FileAttributes]::ReparsePoint){exit 2} }; [Console]::WriteLine('OK') }";
  const executable = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(executable, ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  });
  let pending: ((ok: boolean) => void) | undefined;
  let failed = false;
  function settle(ok: boolean) {
    const resolve = pending;
    pending = undefined;
    resolve?.(ok);
  }
  function fail() { failed = true; settle(false); }
  const replies = createInterface({ input: child.stdout, crlfDelay: Infinity });
  replies.on("line", line => line === "OK" && pending ? settle(true) : fail());
  child.once("error", fail);
  child.once("close", fail);
  child.stdin.on("error", fail);
  const timer = setTimeout(() => { fail(); child.kill(); }, 4400);
  async function check(paths: string[]) {
    if (!paths.length) return;
    if (failed || pending) denied();
    const ok = await new Promise<boolean>(resolve => {
      pending = resolve;
      child.stdin.write(JSON.stringify(paths) + "\n", "utf8");
    });
    if (!ok) denied();
  }
  try { return await verify(check); }
  finally {
    clearTimeout(timer);
    replies.close();
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}
interface Approval { root: string; identity: string; fingerprint: string; generation: string; expires: number; active: boolean; now: () => number }
interface Snapshot {
  root: string; approval: Approval; invalid: boolean; failure?: ProjectAccessError; id: string;
  files: Map<string, Buffer>; bytes: number; deadline: number; signal?: AbortSignal; selected?: ReadonlySet<string>;
  omitted: { protected: number; oversized: number; unsupported: number; traversalBound: boolean };
  stats: Map<string, Stats>; directories: Map<string, Dirent<string>[]>;
  scannerMetadataCandidates: string[];
}
const current = new AsyncLocalStorage<Snapshot>();
const counts = { inventories: 0, reads: 0, opens: 0 };
export function acquisitionCounts() { return { ...counts }; }
function validGrant(grant: Approval) {
  if (!grant.active || grant.now() >= grant.expires) throw new ProjectAccessError("project_access_grant_required");
}
function activeSnapshot(snapshot: Snapshot) {
  validGrant(snapshot.approval);
  if (snapshot.invalid) throw snapshot.failure ?? new ProjectAccessError();
  if (snapshot.signal?.aborted || performance.now() >= snapshot.deadline) throw new ProjectAccessError("project_access_timeout");
}
async function verifyRoot(root: string, expected: string) {
  try {
    if (identity(await checkedDirectory(root)) !== expected) denied();
  } catch {
    throw new ProjectAccessError("project_access_root_unavailable");
  }
}
function invalidate(snapshot: Snapshot, error: ProjectAccessError): never {
  snapshot.invalid = true;
  snapshot.failure ??= error;
  throw error;
}
async function fresh(snapshot: Snapshot): Promise<void> {
  activeSnapshot(snapshot);
  try { await verifyRoot(snapshot.root, snapshot.approval.identity); }
  catch { invalidate(snapshot, new ProjectAccessError("project_access_root_unavailable")); }
  activeSnapshot(snapshot);
}
async function context(file: string): Promise<{ snapshot: Snapshot; relative: string }> {
  const snapshot = current.getStore();
  if (!snapshot) denied();
  activeSnapshot(snapshot);
  return { snapshot, relative: relativePath(snapshot.root, file) };
}
async function fileFresh(snapshot: Snapshot, relative: string, captured = snapshot.stats.get(relative)): Promise<void> {
  if (!captured) denied();
  try {
    const name = path.join(snapshot.root, relative), stat = await native.lstat(name);
    if (stat.isSymbolicLink() || identity(stat) !== identity(captured) || !samePath(await native.realpath(name), name) ||
        stat.size !== captured.size || stat.mtimeMs !== captured.mtimeMs || stat.ctimeMs !== captured.ctimeMs || (stat.isFile() && stat.nlink !== 1)) {
      throw new ProjectAccessError("project_access_source_changed");
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    invalidate(snapshot, code === "ENOENT" || code === "project_access_source_changed"
      ? new ProjectAccessError("project_access_source_changed") : new ProjectAccessError());
  }
}
export function sourceSnapshotIdentity() {
  const snapshot = current.getStore();
  if (!snapshot) denied();
  activeSnapshot(snapshot);
  return { id: snapshot.id, operations: ["READ"] as const, physicalModify: false as const, patchValidation: "NOT_PERFORMED" as const };
}

export function snapshotFiles() {
  const snapshot = current.getStore();
  if (!snapshot) denied();
  activeSnapshot(snapshot);
  return [...snapshot.stats].filter(([, stat]) => stat.isFile()).map(([name, stat]) => ({ relative: name.split(path.sep).join("/"), sizeBytes: stat.size }));
}

export function desktopAnalysisSnapshotSeal() {
  const snapshot = current.getStore();
  if (!snapshot) denied();
  activeSnapshot(snapshot);
  const files = [...snapshot.stats].sort(([left], [right]) => left.localeCompare(right))
    .map(([file, stat]) => [file, identity(stat), stat.size, stat.mtimeMs, stat.ctimeMs]);
  return hash(JSON.stringify([snapshot.approval.generation, files, snapshot.omitted]));
}

export function sourceCoverage() {
  const snapshot = current.getStore();
  if (!snapshot) denied();
  activeSnapshot(snapshot);
  return { ...snapshot.omitted, acquiredFiles: snapshot.files.size, acquiredBytes: snapshot.bytes };
}

export function acquiredSourceDigests() {
  const snapshot = current.getStore();
  if (!snapshot) denied();
  activeSnapshot(snapshot);
  return [...snapshot.files].map(([file, bytes]) => [file, hash(bytes)] as const);
}

export function sourceAcquisitionReceipts() {
  const snapshot = current.getStore();
  if (!snapshot) denied();
  activeSnapshot(snapshot);
  return [...snapshot.files].map(([relative, bytes]) => ({
    pathSha256: hash(relative.split(path.sep).join("/")), sha256: hash(bytes), bytes: bytes.length,
  }));
}

export async function verifyAcquiredSourceDigests(digests: readonly (readonly [string, string])[]) {
  for (const [relative, expected] of digests) {
    const snapshot = current.getStore();
    if (!snapshot) denied();
    await sourceFs.readFile(path.join(snapshot.root, relative), "utf8").catch(() => denied());
    const bytes = snapshot.files.get(relative);
    if (!bytes || hash(bytes) !== expected) denied();
  }
}

export function taskPackSnapshot() {
  const snapshot = current.getStore();
  sourceSnapshotIdentity();
  if (!snapshot) denied();
  return {
    grant: snapshot.approval.generation,
    files: [...snapshot.stats].filter(([, stat]) => stat.isFile()).map(([relative, stat]) => ({
      path: relative.split(path.sep).join("/"), bytes: stat.size,
      identity: hash(JSON.stringify([identity(stat), stat.size, stat.mtimeMs, stat.ctimeMs])),
    })),
  };
}

interface SourceSelection { paths: readonly string[]; maxFileBytes: number; maxTotalBytes: number }
export interface ProjectRootIdentity { root: string; fingerprint: string }

function physicalRootFingerprint(stat: BigIntStats) {
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n || stat.birthtimeNs <= 0n) denied();
  return hash([stat.dev, stat.ino, stat.birthtimeNs].map(String).join(":"));
}

async function validateRoot(input: string) {
  if (typeof input !== "string" || !path.isAbsolute(input) || input.startsWith("\\\\") || input.includes("\0") ||
      input.split(/[\\/]/u).some(part => part === ".." || protectedName.test(part)) || path.parse(input).root === path.resolve(input)) denied();
  const root = path.resolve(input), stat = await checkedDirectory(root), ancestors = [root];
  const before = physicalRootFingerprint(await native.lstat(root, { bigint: true }));
  for (let p = path.dirname(root); !ancestors.includes(p); p = path.dirname(p)) ancestors.push(p);
  await noReparse(ancestors);
  const canonical = await native.realpath(root);
  const after = await checkedDirectory(root);
  const physical = await native.lstat(root, { bigint: true });
  const fingerprint = physicalRootFingerprint(physical);
  if (!samePath(canonical, root) || identity(after) !== identity(stat) || fingerprint !== before) denied();
  return { root, canonical, fingerprint, physical, stat: after };
}

/** Host assembly only. HTTP and renderer metadata cannot call approve. */
export function createProjectAccess(options: { ttlMs?: number; now?: () => number } = {}) {
  const approved = new Map<string, Approval>(), now = options.now ?? Date.now, ttl = options.ttlMs ?? 15 * 60_000;
  let generation = 0;
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 15 * 60_000) denied();
  async function identifyRoot(input: string): Promise<ProjectRootIdentity> {
    const { canonical, fingerprint } = await validateRoot(input);
    return { root: canonical, fingerprint };
  }
  async function approve(input: string, expected?: ProjectRootIdentity): Promise<string> {
    const requestedGeneration = generation;
    const { root, canonical, fingerprint, stat } = await validateRoot(input);
    if (requestedGeneration !== generation ||
        (expected && (!samePath(canonical, expected.root) || expected.fingerprint !== fingerprint))) denied();
    const previous = approved.get(rootKey(root));
    if (previous) previous.active = false;
    approved.set(rootKey(root), { root, identity: identity(stat), fingerprint, generation: randomBytes(32).toString("hex"), expires: now() + ttl, active: true, now });
    return root;
  }
  function revoke() { generation++; for (const grant of approved.values()) grant.active = false; approved.clear(); }
  async function run<T>(input: string, action: () => Promise<T>, selection?: SourceSelection, analysis = false, signal?: AbortSignal): Promise<T> {
    if (typeof input !== "string" || !path.isAbsolute(input) || input.split(/[\\/]/u).some(part => part === "..")) denied();
    const root = path.resolve(input), record = approved.get(rootKey(root));
    if (!record) throw new ProjectAccessError("project_access_grant_required");
    const grant: Approval = record;
    validGrant(grant);
    await verifyRoot(root, grant.identity);
    const snapshot: Snapshot = {
      root, approval: grant, invalid: false, id: "", files: new Map(), stats: new Map(), directories: new Map(),
      scannerMetadataCandidates: [],
      bytes: 0, deadline: performance.now() + (selection || analysis ? 5500 : 6500), signal,
      selected: selection && new Set(selection.paths), omitted: { protected: 0, oversized: 0, unsupported: 0, traversalBound: false },
    };
    let entries = 0;
    const allPaths: string[] = [];
    const queue = [{ directory: root, depth: 0 }];
    counts.inventories += 1;
    await withReparseVerifier(async checkReparse => {
      let verifiedDepth = -1;
      for (const { directory, depth } of queue) {
        activeSnapshot(snapshot);
        if (verifiedDepth < depth) {
          await checkReparse(queue.filter(item => item.depth === depth).map(item => item.directory));
          verifiedDepth = depth;
        }
        const stat = await checkedDirectory(directory);
        snapshot.stats.set(relativePath(root, directory), stat);
        const admitted: Dirent<string>[] = [];
        snapshot.directories.set(relativePath(root, directory), admitted);
        if (snapshot.omitted.traversalBound && entries >= 2400) continue;
        // Stream directory entries so a single huge directory cannot allocate an unbounded listing.
        for await (const entry of await native.opendir(directory)) {
          activeSnapshot(snapshot);
          if (++entries > 2400) { snapshot.omitted.traversalBound = true; break; }
          const file = path.join(directory, entry.name), relative = relativePath(root, file);
          if (protectedEntry(entry.name, relative.split(path.sep).join("/"), depth === 0)) {
            if (entry.isFile() && isEnvironmentTemplateName(entry.name)) snapshot.scannerMetadataCandidates.push(relative);
            snapshot.omitted.protected++;
            continue;
          }
          if (entry.isSymbolicLink()) denied();
          if (entry.isDirectory()) {
            if (depth >= 7) { snapshot.omitted.traversalBound = true; continue; }
            queue.push({ directory: file, depth: depth + 1 });
            admitted.push(entry);
            continue;
          }
          if (!entry.isFile() || !readable.test(entry.name)) {
            if (entry.isFile() && packageManagerForLockFile(entry.name)) snapshot.scannerMetadataCandidates.push(relative);
            snapshot.omitted.unsupported++;
            continue;
          }
          const meta = await native.lstat(file);
          if (meta.isSymbolicLink() || !meta.isFile()) denied();
          if (meta.nlink !== 1) { snapshot.omitted.unsupported++; continue; }
          if (meta.size > 1_048_576) { snapshot.omitted.oversized++; continue; }
          allPaths.push(file);
          admitted.push(entry);
          snapshot.stats.set(relative, meta);
        }
      }
      await checkReparse(allPaths);
    });
    if (selection) {
      const sizes = selection.paths.map(name => {
        const stat = snapshot.stats.get(name.split("/").join(path.sep));
        if (!stat?.isFile() || stat.size < 1 || stat.size > selection.maxFileBytes) denied();
        return stat.size;
      });
      if (sizes.reduce((sum, size) => sum + size, 0) > selection.maxTotalBytes) denied();
    }
    snapshot.id = hash(JSON.stringify([grant.identity, randomBytes(16).toString("hex")]));
    return current.run(snapshot, async () => {
      await fresh(snapshot);
      const result = await action();
      await fresh(snapshot);
      for (const relative of snapshot.files.keys()) await fileFresh(snapshot, relative);
      activeSnapshot(snapshot);
      return result;
    });
  }
  function remove(root: string) {
    const grant = approved.get(rootKey(root));
    if (grant) grant.active = false;
    approved.delete(rootKey(root));
  }
  async function isApproved(root: string) {
    const grant = approved.get(rootKey(root));
    if (!grant) return false;
    try {
      validGrant(grant);
      const stat = await checkedDirectory(root);
      validGrant(grant);
      return identity(stat) === grant.identity;
    } catch { return false; }
  }
  // Private provenance for the fixed AGENTS.md command. It carries no write authority.
  async function agentsRootPin(root: string): Promise<AgentsRootPin & { generation: string }> {
    const grant = approved.get(rootKey(root));
    if (!grant) denied();
    validGrant(grant);
    const { canonical, physical, fingerprint } = await validateRoot(root);
    validGrant(grant);
    if (fingerprint !== grant.fingerprint || !samePath(canonical, grant.root)) denied();
    return {
      root: canonical,
      volume: String(physical.dev),
      inode: String(physical.ino),
      created: String(physical.birthtimeNs / 100n + 116444736000000000n), // Unix ns to Windows FILETIME.
      expires: grant.expires,
      generation: grant.generation,
    };
  }
  async function readGitHead(root: string) {
    const record = approved.get(rootKey(root));
    if (!record || !samePath(root, record.root)) denied();
    const grant: Approval = record;
    async function checkRoot() {
      validGrant(grant);
      if (identity(await checkedDirectory(root)) !== grant.identity) denied();
      validGrant(grant);
    }
    await checkRoot();
    const gitDir = path.join(root, ".git");
    const head = path.join(gitDir, "HEAD");
    const dir = await native.lstat(gitDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (dir === null) {
      await checkRoot();
      return { state: "missing" } as const;
    }
    // Linked worktrees, gitdir pointers, symlinks and reparse points are
    // outside this fixed metadata operation. No Git process or config is read.
    if (!dir.isDirectory() || dir.isSymbolicLink()) {
      await checkRoot();
      return { state: "unsupported" } as const;
    }
    const expectedDir = identity(await checkedDirectory(gitDir));
    if (expectedDir !== identity(dir)) denied();
    const expected = await native.lstat(head);
    if (!expected.isFile() || expected.isSymbolicLink() || expected.nlink !== 1 || expected.size < 1 || expected.size > 512 ||
        !samePath(await native.realpath(head), head)) denied();
    await noReparse([root, gitDir, head]);
    await checkRoot();
    const handle = await native.open(head, "r");
    let bytes: Buffer;
    try {
      const current = await handle.stat();
      if (identity(current) !== identity(expected) || !current.isFile() || current.nlink !== 1 ||
          current.size !== expected.size || current.mtimeMs !== expected.mtimeMs || current.ctimeMs !== expected.ctimeMs) denied();
      bytes = Buffer.alloc(current.size);
      if ((await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) denied();
      const after = await handle.stat();
      if (identity(after) !== identity(expected) || after.size !== expected.size || after.nlink !== 1 ||
          after.mtimeMs !== expected.mtimeMs || after.ctimeMs !== expected.ctimeMs) denied();
    } finally {
      await handle.close();
    }
    await noReparse([root, gitDir, head]);
    const after = await native.lstat(head);
    if (after.isSymbolicLink() || identity(after) !== identity(expected) || after.nlink !== 1 ||
        after.mtimeMs !== expected.mtimeMs || after.ctimeMs !== expected.ctimeMs ||
        !samePath(await native.realpath(head), head) ||
        identity(await checkedDirectory(gitDir)) !== expectedDir) denied();
    await checkRoot();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
    const symbolic = /^ref: refs\/heads\/([\p{L}\p{N}._\/-]{1,200})$/u.exec(text);
    if (symbolic && symbolic[1].split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock") && !part.endsWith(".")) &&
        !symbolic[1].includes("..")) return { state: "branch", branch: symbolic[1] } as const;
    if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(text)) return { state: "detached", oid: text } as const;
    return { state: "unsupported" } as const;
  }
  async function readProjectGit(root: string): Promise<DesktopGitResult> {
    const record = approved.get(rootKey(root));
    if (!record || !samePath(root, record.root)) denied();
    const grant: Approval = record;
    const assertActive = () => validGrant(grant);
    async function checkRoot() {
      assertActive();
      await verifyRoot(root, grant.identity);
      assertActive();
    }
    await checkRoot();
    try {
      const head = await readGitHead(root);
      assertActive();
      if (head.state !== "branch" && head.state !== "detached") return { kind: head.state };
      const result = await withGitReadSnapshot(root, head, {
        assertActive, verifyRoot: checkRoot, verifyReparse: noReparse,
        isProtected: isProtectedProjectPath,
      }, snapshot => collectDesktopGit(head, snapshot));
      const latest = await readGitHead(root);
      assertActive();
      if (JSON.stringify(latest) !== JSON.stringify(head)) return { kind: "read_error" };
      return result;
    } catch (error) {
      await checkRoot();
      return { kind: error instanceof GitReadError ? error.code : "read_error" };
    }
  }
  async function readProjectGitOrigin(root: string) {
    const record = approved.get(rootKey(root));
    if (!record || !samePath(root, record.root)) return denied();
    const grant: Approval = record;
    const assertActive = () => validGrant(grant);
    async function checkRoot() {
      assertActive();
      if (identity(await checkedDirectory(root)) !== grant.identity) denied();
      assertActive();
    }
    const head = await readGitHead(root);
    if (head.state !== "branch" && head.state !== "detached") return { head, urls: [] };
    const urls = await readGitOriginConfig(root, { assertActive, verifyRoot: checkRoot, verifyReparse: noReparse });
    const currentHead = await readGitHead(root);
    if (JSON.stringify(currentHead) !== JSON.stringify(head)) throw new GitReadError("read_error");
    return { head, urls };
  }
  return Object.freeze({ identifyRoot, approve, revoke, run, remove, isApproved, agentsRootPin, readGitHead, readProjectGit, readProjectGitOrigin,
    roots: () => [...approved.values()].map(grant => grant.root) });
}

// The source port never falls back to native path reads and has no writer.
const sourceFs = {
  async scannerInventoryLimited(root: string): Promise<boolean> {
    const { snapshot, relative } = await context(root);
    if (relative !== "") denied();
    return snapshot.omitted.traversalBound;
  },
  // Only the project scanner consumes this evidence. Keep these paths outside
  // the source inventory and every port that can return file contents.
  async scannerMetadata(root: string, inspectedDirectories: readonly string[]): Promise<string[]> {
    const { snapshot, relative } = await context(root);
    if (relative !== "") denied();
    const directories = new Set([".", ...inspectedDirectories]);
    const verified = new Map<string, Stats>();
    for (const candidate of snapshot.scannerMetadataCandidates) {
      activeSnapshot(snapshot);
      const directory = path.dirname(candidate);
      if (!directories.has(directory.split(path.sep).join("/"))) continue;
      await fileFresh(snapshot, directory === "." ? "" : directory);
      const stat = await native.lstat(path.join(snapshot.root, candidate)).catch(() => undefined);
      if (stat?.isFile() && !stat.isSymbolicLink() && stat.nlink === 1) verified.set(candidate, stat);
    }
    if (!verified.size) return [];
    await noReparse([...verified.keys()].map(candidate => path.join(snapshot.root, candidate)));
    for (const [candidate, stat] of verified) {
      activeSnapshot(snapshot);
      await fileFresh(snapshot, candidate, stat);
    }
    await fresh(snapshot);
    return [...verified.keys()].map(candidate => candidate.split(path.sep).join("/"));
  },
  async readFile(file: string, _encoding: "utf-8" | "utf8"): Promise<string> {
    const { snapshot, relative } = await context(file);
    const stat = snapshot.stats.get(relative);
    if (!stat?.isFile() || (snapshot.selected && !snapshot.selected.has(relative.split(path.sep).join("/")))) denied();
    const name = path.join(snapshot.root, relative);
    await fileFresh(snapshot, relative);
    const cached = snapshot.files.get(relative);
    if (cached) return new TextDecoder("utf-8", { fatal: true }).decode(cached);
    const ancestors = [];
    for (let p = path.dirname(name); p !== snapshot.root; p = path.dirname(p)) ancestors.push(p);
    for (const ancestor of ancestors) await fileFresh(snapshot, path.relative(snapshot.root, ancestor));
    await fresh(snapshot);
    activeSnapshot(snapshot);
    if (snapshot.bytes + stat.size > 8_388_608) throw new ProjectAccessError("project_access_content_budget");
    snapshot.bytes += stat.size;
    const handle = await native.open(name, "r");
    counts.opens += 1;
    try {
      activeSnapshot(snapshot);
      const matches = (value: Stats) => value.isFile() && value.nlink === 1 && identity(value) === identity(stat) &&
        value.size === stat.size && value.mtimeMs === stat.mtimeMs && value.ctimeMs === stat.ctimeMs;
      if (!matches(await handle.stat())) invalidate(snapshot, new ProjectAccessError("project_access_source_changed"));
      activeSnapshot(snapshot);
      const bytes = Buffer.alloc(stat.size);
      const read = await handle.read(bytes, 0, bytes.length, 0);
      counts.reads += 1;
      if (read.bytesRead !== stat.size || !matches(await handle.stat())) {
        invalidate(snapshot, new ProjectAccessError("project_access_source_changed"));
      }
      await fileFresh(snapshot, relative);
      for (const ancestor of ancestors) await fileFresh(snapshot, path.relative(snapshot.root, ancestor));
      await fresh(snapshot);
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      snapshot.files.set(relative, bytes);
      return decoded;
    } finally { await handle.close(); }
  },
  async stat(file: string): Promise<Stats> {
    const { snapshot, relative } = await context(file), stat = snapshot.stats.get(relative);
    if (!stat) denied(); // Absent AGENTS.md/package files are legitimate scanner probes.
    return stat;
  },
  async access(file: string): Promise<void> { await sourceFs.stat(file); },
  async readdir(file: string, _options: { withFileTypes: true; encoding?: "utf8" }): Promise<Dirent<string>[]> {
    const { snapshot, relative } = await context(file), entries = snapshot.directories.get(relative), stat = snapshot.stats.get(relative);
    if (!entries || !stat) denied();
    return [...entries];
  },
  async writeFile(..._args: unknown[]): Promise<never> { const snapshot=current.getStore();if(snapshot)snapshot.invalid=true;return denied(); },
};
export default sourceFs;
