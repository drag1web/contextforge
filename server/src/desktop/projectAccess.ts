import { isSecretLikePath } from "../selection/safetyPolicy.js";
import native from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Stats, Dirent } from "node:fs";

export class ProjectAccessError extends Error {
  constructor() { super("project_access_denied"); this.name = "ProjectAccessError"; }
}
function denied(): never { throw new ProjectAccessError(); }
const samePath = (a: string, b: string) => process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
const rootKey = (p: string) => process.platform === "win32" ? p.toLowerCase() : p;
const identity = (s: Stats) => `${s.dev}:${s.ino}:${s.birthtimeMs}`;
const hash = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const skip = new Set([".git", "node_modules", "dist", "build", "coverage", ".next", ".cache", ".env", ".ssh", ".aws", ".azure"]);
const readable = /\.(?:[cm]?[jt]sx?|json|md|txt|html|css|scss|yaml|yml|toml)$/iu;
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
  const command = "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); $p=[Console]::In.ReadToEnd()|ConvertFrom-Json; foreach($f in $p){$i=Get-Item -Force -LiteralPath $f;if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){exit 2}}";
  const executable = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await new Promise<void>((resolve, reject) => {
    const child = execFile(executable, ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: 5000, maxBuffer: 4096 }, error => error ? reject(new ProjectAccessError()) : resolve());
    child.stdin?.end(Buffer.from(JSON.stringify(paths), "utf8"));
  });
}
interface Approval { root: string; identity: string; generation: string; expires: number; active: boolean; now: () => number }
interface Snapshot {
  root: string; approval: Approval; invalid: boolean; id: string;
  files: Map<string, Buffer>; stats: Map<string, Stats>; directories: Map<string, Dirent<string>[]>;
}
const current = new AsyncLocalStorage<Snapshot>();
const counts = { inventories: 0, reads: 0, opens: 0 };
export function acquisitionCounts() { return { ...counts }; }
function validGrant(grant: Approval) { if (!grant.active || grant.now() >= grant.expires) denied(); }
async function fresh(snapshot: Snapshot): Promise<void> {
  try {
    validGrant(snapshot.approval);
    if (snapshot.invalid || identity(await checkedDirectory(snapshot.root)) !== snapshot.approval.identity) denied();
  } catch { snapshot.invalid = true; denied(); }
}
async function context(file: string): Promise<{ snapshot: Snapshot; relative: string }> {
  const snapshot = current.getStore();
  if (!snapshot) denied();
  try { await fresh(snapshot); return { snapshot, relative: relativePath(snapshot.root, file) }; }
  catch { snapshot.invalid = true; denied(); }
}
async function fileFresh(snapshot: Snapshot, relative: string): Promise<void> {
  const captured = snapshot.stats.get(relative);
  if (!captured) denied();
  try {
    const name = path.join(snapshot.root, relative), stat = await native.lstat(name);
    if (stat.isSymbolicLink() || identity(stat) !== identity(captured) || !samePath(await native.realpath(name), name) ||
        stat.size !== captured.size || stat.mtimeMs !== captured.mtimeMs || stat.ctimeMs !== captured.ctimeMs || (stat.isFile() && stat.nlink !== 1)) denied();
  } catch { snapshot.invalid = true; denied(); }
}
export function sourceSnapshotIdentity() {
  const snapshot = current.getStore();
  if (!snapshot || snapshot.invalid) denied();
  validGrant(snapshot.approval);
  return { id: snapshot.id, operations: ["READ"] as const, physicalModify: false as const, patchValidation: "NOT_PERFORMED" as const };
}

export function snapshotFiles() {
  const snapshot = current.getStore();
  if (!snapshot || snapshot.invalid) denied();
  validGrant(snapshot.approval);
  return [...snapshot.files].map(([name, bytes]) => ({ relative: name.split(path.sep).join("/"), sizeBytes: bytes.length }));
}

export function desktopAnalysisSnapshotSeal() {
  const snapshot = current.getStore();
  if (!snapshot || snapshot.invalid) denied();
  validGrant(snapshot.approval);
  const contents = [...snapshot.files].sort(([left], [right]) => left.localeCompare(right))
    .map(([file, bytes]) => [file, identity(snapshot.stats.get(file)!), hash(bytes)]);
  return hash(JSON.stringify([snapshot.approval.generation, contents]));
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

/** Host assembly only. HTTP and renderer metadata cannot call approve. */
export function createProjectAccess(options: { ttlMs?: number; now?: () => number } = {}) {
  const approved = new Map<string, Approval>(), now = options.now ?? Date.now, ttl = options.ttlMs ?? 15 * 60_000;
  let generation = 0;
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 15 * 60_000) denied();
  async function approve(input: string): Promise<string> {
    if (typeof input !== "string" || !path.isAbsolute(input) || input.startsWith("\\\\") || input.includes("\0") ||
        input.split(/[\\/]/u).some(part => part === "..") || path.parse(input).root === path.resolve(input)) denied();
    const requestedGeneration = generation;
    const root = path.resolve(input), stat = await checkedDirectory(root), ancestors = [root];
    for (let p = path.dirname(root); !ancestors.includes(p); p = path.dirname(p)) ancestors.push(p);
    await noReparse(ancestors);
    if (identity(await checkedDirectory(root)) !== identity(stat) || requestedGeneration !== generation) denied();
    const previous = approved.get(rootKey(root));
    if (previous) previous.active = false;
    approved.set(rootKey(root), { root, identity: identity(stat), generation: randomBytes(32).toString("hex"), expires: now() + ttl, active: true, now });
    return root;
  }
  function revoke() { generation++; for (const grant of approved.values()) grant.active = false; approved.clear(); }
  async function run<T>(input: string, action: () => Promise<T>, selection?: SourceSelection, analysis = false): Promise<T> {
    if (typeof input !== "string" || !path.isAbsolute(input) || input.split(/[\\/]/u).some(part => part === "..")) denied();
    const root = path.resolve(input), record = approved.get(rootKey(root));
    if (!record) denied();
    const grant: Approval = record;
    validGrant(grant);
    if (identity(await checkedDirectory(root)) !== grant.identity) denied();
    const snapshot: Snapshot = { root, approval: grant, invalid: false, id: "", files: new Map(), stats: new Map(), directories: new Map() };
    const selected = selection && new Set(selection.paths);
    const deadline = selection || analysis ? performance.now() + 5500 : Infinity;
    function checkBudget() { if (performance.now() >= deadline) denied(); }
    let entries = 0, totalBytes = 0;
    const allPaths: string[] = [], files: { file: string; relative: string; stat: Stats }[] = [];
    counts.inventories += 1;
    async function walk(directory: string, depth: number) {
      if (depth > 7) denied();
      validGrant(grant);
      const stat = await checkedDirectory(directory);
      allPaths.push(directory); snapshot.stats.set(relativePath(root, directory), stat);
      const admitted: Dirent<string>[] = [];
      validGrant(grant);
      for (const entry of await native.readdir(directory, { withFileTypes: true })) {
        checkBudget();
        if (++entries > 1200) denied();
        if (skip.has(entry.name.toLowerCase()) || entry.name.startsWith(".env") || /(?:secret|credential|private[-_]?key)/iu.test(entry.name)) continue;
        const file = path.join(directory, entry.name), relative = relativePath(root, file);
        if (analysis && isSecretLikePath(relative.split(path.sep).join("/"))) continue;
        const meta = await native.lstat(file);
        if (meta.isSymbolicLink() || !samePath(await native.realpath(file), file)) denied();
        allPaths.push(file);
        if (meta.isDirectory()) { admitted.push(entry); await walk(file, depth + 1); continue; }
        if (!meta.isFile() || meta.nlink !== 1 || !readable.test(entry.name)) continue;
        if (meta.size > 1_048_576 || (totalBytes += meta.size) > 8_388_608) denied();
        files.push({ file, relative, stat: meta }); admitted.push(entry); snapshot.stats.set(relative, meta);
      }
      snapshot.directories.set(relativePath(root, directory), admitted);
    }
    await walk(root, 0);
    await noReparse(allPaths);
    const captured = selected ? files.filter(file => selected.has(file.relative.split(path.sep).join("/"))) : files;
    if (selection && (captured.length !== selection.paths.length ||
        captured.some(file => file.stat.size < 1 || file.stat.size > selection.maxFileBytes) ||
        captured.reduce((sum, file) => sum + file.stat.size, 0) > selection.maxTotalBytes)) denied();
    for (const { file, relative, stat } of captured) {
      checkBudget();
      await fresh(snapshot);
      await fileFresh(snapshot, relative);
      validGrant(grant);
      const handle = await native.open(file, "r"); counts.opens += 1;
      try {
        validGrant(grant);
        const before = await handle.stat();
        if (identity(before) !== identity(stat) || before.size !== stat.size || before.nlink !== 1 || !before.isFile()) denied();
        validGrant(grant);
        const bytes = Buffer.alloc(stat.size), read = await handle.read(bytes, 0, bytes.length, 0); counts.reads += 1;
        const after = await handle.stat();
        if (read.bytesRead !== stat.size || identity(after) !== identity(stat) || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) denied();
        await fileFresh(snapshot, relative); await fresh(snapshot);
        snapshot.files.set(relative, bytes);
      } finally { await handle.close(); }
    }
    snapshot.id = hash(JSON.stringify([grant.identity, randomBytes(16).toString("hex"), [...snapshot.files].map(([p,b])=>[p,hash(b)])]));
    return current.run(snapshot, async () => {
      const result = await action();
      await fresh(snapshot);
      for (const relative of snapshot.files.keys()) await fileFresh(snapshot, relative);
      checkBudget();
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
  return Object.freeze({ approve, revoke, run, remove, isApproved, readGitHead, roots: () => [...approved.values()].map(grant => grant.root) });
}

// The source port never falls back to native path reads and has no writer.
const sourceFs = {
  async readFile(file: string, _encoding: "utf-8" | "utf8"): Promise<string> {
    const { snapshot, relative } = await context(file); await fileFresh(snapshot, relative);
    const bytes = snapshot.files.get(relative);
    if (!bytes) { snapshot.invalid = true; denied(); }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  },
  async stat(file: string): Promise<Stats> {
    const { snapshot, relative } = await context(file), stat = snapshot.stats.get(relative);
    if (!stat) denied(); // Absent AGENTS.md/package files are legitimate scanner probes.
    if (stat.isFile()) await fileFresh(snapshot, relative);
    return stat;
  },
  async access(file: string): Promise<void> { await sourceFs.stat(file); },
  async readdir(file: string, _options: { withFileTypes: true; encoding?: "utf8" }): Promise<Dirent<string>[]> {
    const { snapshot, relative } = await context(file), entries = snapshot.directories.get(relative), stat = snapshot.stats.get(relative);
    if (!entries || !stat) denied();
    if (identity(await checkedDirectory(file)) !== identity(stat)) { snapshot.invalid = true; denied(); }
    return [...entries];
  },
  async writeFile(..._args: unknown[]): Promise<never> { const snapshot=current.getStore();if(snapshot)snapshot.invalid=true;return denied(); },
};
export default sourceFs;
