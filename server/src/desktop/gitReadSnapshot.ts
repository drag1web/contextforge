import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import type { Stats } from "node:fs";
import os from "node:os";
import path from "node:path";

export type GitHead = { state: "branch"; branch: string } | { state: "detached"; oid: string }
  | { state: "missing" | "unsupported" };
export type GitReadFailure = "unavailable" | "unsupported" | "read_error" | "limited";
export class GitReadError extends Error {
  constructor(readonly code: GitReadFailure) { super(code); }
}

export function validGitPath(value: string) {
  return value.length > 0 && value.length <= 500 && !/[\\:\x00-\x1f\x7f<>"|?*]/u.test(value) &&
    value.split("/").every(part => part && part !== "." && part !== ".." && !/[. ]$/u.test(part) &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));
}

interface GitReadBoundary {
  assertActive(): void;
  verifyRoot(): Promise<void>;
  verifyReparse(paths: string[]): Promise<void>;
  isProtected(relative: string): boolean;
}

const noEntry = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return null;
  throw error;
};
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const sameIdentity = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs &&
  a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const objectName = "[a-f0-9]";
const packFile = new RegExp(`^pack-(?:${objectName}{40}|${objectName}{64})\\.(?:pack|idx)$`, "u");
const looseFile = new RegExp(`^(?:${objectName}{38}|${objectName}{62})$`, "u");
const fileLimit = 64 * 1024 * 1024;
const byteLimit = 384 * 1024 * 1024;
const entryLimit = 32_000;

async function findGit(project: string) {
  const command = process.platform === "win32" ? "git.exe" : "git";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).map(p => p.replace(/^"|"$/gu, ""))) {
    if (!path.isAbsolute(dir) || dir.startsWith("\\\\")) continue;
    try {
      const target = await fs.realpath(path.join(dir, command));
      const relative = path.relative(project, target);
      if (!relative || (!path.isAbsolute(relative) && !relative.startsWith(".." + path.sep))) continue;
      if ((await fs.stat(target)).isFile()) return target;
    } catch { /* Continue through the host's executable search path. */ }
  }
  throw new GitReadError("unavailable");
}

const nullFile = process.platform === "win32" ? "NUL" : "/dev/null";

function runScratchGit(executable: string, scratch: string, args: string[], allowedExitCodes: readonly number[], timeout: number, input?: Buffer) {
  return new Promise<{ text: string; exitCode: number }>((resolve, reject) => {
    const child = execFile(executable, ["--no-optional-locks", "--no-pager", "-c", "protocol.allow=never", ...args], {
      cwd: scratch, shell: false, windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024, encoding: "buffer",
      env: {
        SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: "",
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: nullFile, GIT_CONFIG_SYSTEM: nullFile,
        GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0", GIT_ATTR_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0", GIT_PROTOCOL_FROM_USER: "0", GIT_PAGER: "", LC_ALL: "C",
      },
    }, (error, stdout) => {
      const code = error?.code ?? 0;
      if (typeof code !== "number" || !allowedExitCodes.includes(code)) {
        reject(new GitReadError(code === "ENOENT" ? "unavailable" : error?.killed || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "limited" : "read_error"));
        return;
      }
      try { resolve({ text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stdout), exitCode: code }); }
      catch { reject(new GitReadError("unsupported")); }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

async function scratchForGit(root: string) {
  const scratchParent = await fs.realpath(os.tmpdir());
  const relative = path.relative(root, scratchParent);
  if (!relative || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))) {
    throw new GitReadError("unsupported");
  }
  return fs.mkdtemp(path.join(scratchParent, "contextforge-git-"));
}

// Read one fixed key using the same isolation as Working Tree. The project
// config is passed on stdin and is never loaded as an active Git config.
export async function readGitOriginConfig(root: string, boundary: Omit<GitReadBoundary, "isProtected">) {
  await boundary.verifyRoot();
  const directory = path.join(root, ".git");
  const file = path.join(directory, "config");
  const dir = await fs.lstat(directory);
  if (!dir.isDirectory() || dir.isSymbolicLink() || !samePath(await fs.realpath(directory), directory)) {
    throw new GitReadError("unsupported");
  }
  const expected = await fs.lstat(file).catch(noEntry);
  if (!expected) {
    await boundary.verifyRoot();
    return [];
  }
  if (!expected.isFile() || expected.isSymbolicLink() || expected.nlink !== 1 || expected.size > 65536 ||
      !samePath(await fs.realpath(file), file)) throw new GitReadError("unsupported");
  await boundary.verifyReparse([root, directory, file]);
  await boundary.verifyRoot();
  const input = await fs.open(file, "r");
  const bytes = Buffer.alloc(expected.size);
  try {
    if (!sameIdentity(expected, await input.stat())) throw new GitReadError("read_error");
    if ((await input.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length ||
        !sameIdentity(expected, await input.stat())) throw new GitReadError("read_error");
  } finally { await input.close(); }
  const executable = await findGit(root);
  const scratch = await scratchForGit(root);
  try {
    boundary.assertActive();
    const value = await runScratchGit(executable, scratch, [
      `--git-dir=${scratch}`, `--work-tree=${scratch}`,
      "config", "--file", "-", "--no-includes", "--null", "--get-all", "remote.origin.url",
    ], [0, 1], 2000, bytes);
    await boundary.verifyReparse([root, directory, file]);
    const final = await fs.lstat(file);
    if (final.isSymbolicLink() || final.nlink !== 1 || !sameIdentity(expected, final) ||
        !sameIdentity(dir, await fs.lstat(directory))) throw new GitReadError("read_error");
    await boundary.verifyRoot();
    return value.exitCode === 1 ? [] : value.text.split("\0").slice(0, -1);
  } finally {
    bytes.fill(0);
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 2 });
  }
}

export interface GitReadSnapshot {
  git(args: string[], allowedExitCodes?: readonly number[], input?: Buffer): Promise<{ text: string; exitCode: number }>;
  isProtected(relative: string): boolean;
}

/** Git only sees copied bytes and app-owned config. The real worktree is never a Git process argument. */
export async function withGitReadSnapshot<T>(root: string, head: Extract<GitHead, { state: "branch" | "detached" }>,
  boundary: GitReadBoundary, read: (snapshot: GitReadSnapshot) => Promise<T>): Promise<T> {
  const started = performance.now();
  function check() {
    boundary.assertActive();
    if (performance.now() - started > 6000) throw new GitReadError("limited");
  }
  const gitExecutable = await findGit(root);
  const scratch = await scratchForGit(root);
  const gitDir = path.join(scratch, "metadata"), worktree = path.join(scratch, "files");
  const sourceGitDir = path.join(root, ".git");
  const git = async (args: string[], allowedExitCodes: readonly number[] = [0], input?: Buffer) => {
    check();
    const result = await runScratchGit(gitExecutable, scratch, [
      "--no-replace-objects", `--git-dir=${gitDir}`, `--work-tree=${worktree}`,
      "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + nullFile,
      "-c", "core.attributesFile=" + nullFile, "-c", "status.renameLimit=500", "-c", "diff.renameLimit=500",
      "-c", "gc.auto=0", "-c", "maintenance.auto=false", ...args,
    ], allowedExitCodes, Math.max(100, Math.ceil(6000 - (performance.now() - started))), input);
    check();
    return result;
  };
  const directoryStats = new Map<string, Stats>();
  const records = new Map<string, Stats>();
  const planned: Array<{ source: string; target: string; stat: Stats }> = [];
  let bytes = 0, entries = 0;

  async function statDirectory(source: string) {
    check();
    const stat = await fs.lstat(source);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await fs.realpath(source), source)) {
      throw new GitReadError("unsupported");
    }
    directoryStats.set(source, stat);
  }

  function admit(source: string, stat: Stats, limit: number) {
    check();
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new GitReadError("unsupported");
    bytes += stat.size;
    if (stat.size > limit || bytes > byteLimit || records.size >= entryLimit) throw new GitReadError("limited");
    records.set(source, stat);
  }

  async function planFile(base: string, relativeName: string, target: string, limit: number) {
    const source = path.join(base, relativeName);
    const stat = await fs.lstat(source).catch(noEntry);
    if (!stat) return;
    admit(source, stat, limit);
    planned.push({ source, target, stat });
  }

  async function walk(source: string, target: string, relativeName: string,
    admitEntry: (relative: string, dir: boolean) => boolean, maxBytes: number, depth = 0) {
    check();
    if (depth > 32) throw new GitReadError("limited");
    await statDirectory(source);
    for await (const entry of await fs.opendir(source)) {
      check();
      if (++entries > entryLimit) throw new GitReadError("limited");
      const rel = relativeName ? relativeName + "/" + entry.name : entry.name;
      if (!admitEntry(rel, entry.isDirectory())) continue;
      if (!validGitPath(rel) || entry.isSymbolicLink()) throw new GitReadError("unsupported");
      const destination = path.join(target, entry.name);
      if (entry.isDirectory()) await walk(path.join(source, entry.name), destination, rel, admitEntry, maxBytes, depth + 1);
      else await planFile(source, entry.name, destination, maxBytes);
    }
  }

  async function withPinnedFile<T>(source: string, stat: Stats, read: (input: FileHandle) => Promise<T>) {
    check();
    if (!samePath(await fs.realpath(source), source)) throw new GitReadError("unsupported");
    const input = await fs.open(source, "r");
    try {
      const current = await input.stat();
      if (!current.isFile() || current.nlink !== 1 || !sameIdentity(stat, current)) throw new GitReadError("read_error");
      const result = await read(input);
      if (!sameIdentity(stat, await input.stat())) throw new GitReadError("read_error");
      return result;
    } finally { await input.close(); }
  }

  async function copyPinned(source: string, target: string, stat: Stats) {
    await withPinnedFile(source, stat, async input => {
      await fs.mkdir(path.dirname(target), { recursive: true });
      const output = await fs.open(target, "wx", stat.mode & 0o100 ? 0o700 : 0o600);
      const chunk = Buffer.alloc(Math.min(stat.size, 1024 * 1024));
      try {
        for (let offset = 0; offset < stat.size;) {
          check();
          const { bytesRead } = await input.read(chunk, 0, Math.min(chunk.length, stat.size - offset), offset);
          if (!bytesRead) throw new GitReadError("read_error");
          const { bytesWritten } = await output.write(chunk, 0, bytesRead, offset);
          if (bytesWritten !== bytesRead) throw new GitReadError("read_error");
          offset += bytesRead;
        }
      } finally { await output.close(); }
    });
  }

  try {
    await boundary.verifyRoot();
    await fs.mkdir(path.join(gitDir, "objects"), { recursive: true });
    await fs.mkdir(path.join(gitDir, "refs"), { recursive: true });
    await fs.mkdir(worktree);
    await statDirectory(sourceGitDir);
    for (const name of ["index", "packed-refs", "shallow"]) await planFile(sourceGitDir, name, path.join(gitDir, name), fileLimit);
    const configSource = path.join(sourceGitDir, "config");
    const configStat = await fs.lstat(configSource).catch(noEntry);
    if (configStat) admit(configSource, configStat, 65536);
    for (const relativeName of ["info", "objects/info", "refs", "refs/heads"]) {
      const name = path.join(sourceGitDir, relativeName);
      if (await fs.lstat(name).catch(noEntry)) await statDirectory(name);
    }
    for (const name of ["commondir", "gitdir", "objects/info/alternates", "objects/info/http-alternates", "index.lock"]) {
      if (await fs.lstat(path.join(sourceGitDir, name)).catch(noEntry)) throw new GitReadError("unsupported");
    }
    for (const name of ["info/exclude", "info/attributes"]) await planFile(sourceGitDir, name, path.join(gitDir, name), 65536);
    if (head.state === "branch") {
      if (!validGitPath(head.branch)) throw new GitReadError("unsupported");
      const pieces = head.branch.split("/");
      for (let i = 1; i < pieces.length; i++) {
        const directory = path.join(sourceGitDir, "refs", "heads", ...pieces.slice(0, i));
        if (!(await fs.lstat(directory).catch(noEntry))) break;
        await statDirectory(directory);
      }
      const refPath = "refs/heads/" + head.branch;
      await planFile(sourceGitDir, refPath, path.join(gitDir, refPath), 512);
    }
    await walk(path.join(sourceGitDir, "objects"), path.join(gitDir, "objects"), "", (name, dir) => {
      const [bucket, file] = name.split("/");
      if (bucket === "pack" && file?.endsWith(".promisor")) throw new GitReadError("unsupported");
      return dir ? name === "pack" || /^[a-f0-9]{2}$/u.test(name)
        : Boolean(file && (bucket === "pack" ? packFile.test(file) : /^[a-f0-9]{2}$/u.test(bucket) && looseFile.test(file)));
    }, byteLimit);
    await walk(root, worktree, "", rel => !boundary.isProtected(rel), fileLimit);
    await boundary.verifyReparse([...directoryStats.keys(), ...records.keys()]);
    await boundary.verifyRoot();
    for (const { source, target, stat } of planned) {
      await copyPinned(source, target, stat);
    }
    await fs.writeFile(path.join(gitDir, "HEAD"), head.state === "branch" ? `ref: refs/heads/${head.branch}\n` : `${head.oid}\n`, { flag: "wx" });
    const config = new Map<string, string>();
    if (configStat) {
      // Read only inert, allowlisted values. Includes in the original config are never followed.
      const bytes = await withPinnedFile(configSource, configStat, input => input.readFile());
      const { text } = await git(["config", "--file", "-", "--no-includes", "--null", "--get-regexp",
        "^(core\\.(autocrlf|eol|ignorecase|filemode)|extensions\\.(objectformat|refstorage))$"], [0, 1], bytes);
      for (const item of text.split("\0")) {
        const at = item.indexOf("\n");
        if (at >= 0) config.set(item.slice(0, at), item.slice(at + 1));
      }
    }
    const format = config.get("extensions.objectformat");
    if ((format && !["sha1", "sha256"].includes(format)) || config.get("extensions.refstorage") === "reftable") {
      throw new GitReadError("unsupported");
    }
    const core = ["[core]", `repositoryformatversion = ${format === "sha256" ? 1 : 0}`, "bare = false"];
    if (process.platform === "win32") config.set("core.filemode", "false");
    for (const [key, values] of [["autocrlf", ["true", "false", "input"]], ["eol", ["lf", "crlf", "native"]], ["ignorecase", ["true", "false"]], ["filemode", ["true", "false"]]] as const) {
      const val = config.get("core." + key)?.toLowerCase();
      if (val && values.some(value => value === val)) core.push(`${key} = ${val}`);
    }
    if (format === "sha256") core.push("[extensions]", "objectFormat = sha256");
    await fs.writeFile(path.join(gitDir, "config"), core.join("\n") + "\n", { flag: "wx" });
    const value = await read({ git, isProtected: boundary.isProtected });
    // Fail closed on concurrent changes to the captured inputs, including the index.
    for (const [name, before] of [...directoryStats, ...records]) {
      check();
      const after = await fs.lstat(name);
      if (after.isSymbolicLink() || !sameIdentity(before, after)) throw new GitReadError("read_error");
    }
    await boundary.verifyRoot();
    check();
    return value;
  } finally { await fs.rm(scratch, { recursive: true, force: true, maxRetries: 2 }); }
}
