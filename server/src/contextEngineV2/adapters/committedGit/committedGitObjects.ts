import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";

export type CommittedSourceErrorCode = "unauthorized_binding" | "invalid_selection" | "unsafe_path" |
  "unsupported_repository" | "tool_identity" | "missing_source" | "invalid_identity" | "unsupported_content" |
  "byte_limit" | "read_limit" | "cancelled" | "expired" | "closed" | "git_failed";

/** Privacy-safe codes only: never attach Git stderr, task, source or local paths. */
export class CommittedSourceError extends Error {
  constructor(readonly code: CommittedSourceErrorCode) { super(code); this.name = "CommittedSourceError"; }
}
export function requireSource(ok: unknown, code: CommittedSourceErrorCode): asserts ok {
  if (!ok) throw new CommittedSourceError(code);
}
export const sourceSha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");
export const gitObjectOid = (type: string, bytes: Buffer): string =>
  createHash("sha1").update(`${type} ${bytes.length}\0`, "ascii").update(bytes).digest("hex");

export interface CommittedGitSelection {
  readonly repositoryId: string;
  readonly repositoryRoot: string;
  readonly commitOid: string;
  readonly treeOid: string;
  readonly relativePath: string;
  readonly expectedBlobOid?: string;
}
export interface CommittedGitRequest {
  readonly requestId: string;
  readonly signal: AbortSignal;
  /** Same monotonic clock as performance.now(), not a wall-clock date. */
  readonly deadlineMonotonicMs: number;
  readonly maxSourceBytes: number;
  readonly maxReads?: number;
}
export interface AuditedGitExecutable { readonly path: string; readonly sha256: string }
export interface GitProcessRecord {
  readonly command: string;
  pid: number | null;
  exitCode: number | null;
  terminationRequested: boolean;
  closeObserved: boolean;
  stdoutBytes: number;
  stderrBytes: number;
}
export interface GitProcessAudit { opened: number; closed: number; active: number; records: GitProcessRecord[] }
export function assertActive(request: CommittedGitRequest): void {
  requireSource(!request.signal.aborted, "cancelled");
  requireSource(performance.now() < request.deadlineMonotonicMs, "expired");
}
export function validateRelativeSourcePath(value: string): void {
  requireSource(typeof value === "string" && value.length > 0 && value.length <= 240 && !/[\\:\x00-\x1f]/u.test(value) &&
    !value.startsWith("/") && value.split("/").length <= 16 && value.split("/").every(segment =>
      segment.length > 0 && segment !== "." && segment !== ".." && segment.toLowerCase() !== ".git" &&
      !/[. ]$/u.test(segment) && !/[<>"|?*]/u.test(segment) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(segment)), "unsafe_path");
  requireSource(/\.(?:ts|tsx)$/u.test(value), "unsupported_content");
}
function oid(value: string): void { requireSource(typeof value === "string" && /^[a-f0-9]{40}$/u.test(value), "invalid_identity"); }
function decode(bytes: Buffer): string {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    requireSource(Buffer.from(text, "utf8").equals(bytes) && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(text), "unsupported_content");
    return text;
  } catch { throw new CommittedSourceError("unsupported_content"); }
}
async function noLinks(absolute: string): Promise<void> {
  requireSource(path.isAbsolute(absolute) && !absolute.startsWith("\\\\"), "unsafe_path");
  const root = path.parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    requireSource(!(await fs.lstat(current)).isSymbolicLink(), "unsupported_repository");
  }
}

/** Internal raw object loader. Selection/tool trust comes from its backend owner,
 * not from any path, OID, interface or hash. No worktree source reads occur. */
export async function loadCommittedGitSource(
  selection: CommittedGitSelection, request: CommittedGitRequest,
  executable: AuditedGitExecutable, audit: GitProcessAudit,
): Promise<{ text: string; sourceBytes: number; sourceSha256: string; blobOid: string }> {
  requireSource(Number.isSafeInteger(request.maxSourceBytes) && request.maxSourceBytes > 0 && request.maxSourceBytes <= 512000 &&
    Number.isFinite(request.deadlineMonotonicMs) && request.deadlineMonotonicMs <= performance.now() + 30000, "invalid_selection");
  assertActive(request);
  validateRelativeSourcePath(selection.relativePath);
  oid(selection.commitOid); oid(selection.treeOid);
  if (selection.expectedBlobOid !== undefined) oid(selection.expectedBlobOid);
  requireSource(typeof selection.repositoryId === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(selection.repositoryId), "invalid_selection");
  requireSource(path.isAbsolute(selection.repositoryRoot) && path.resolve(selection.repositoryRoot) === selection.repositoryRoot, "unsafe_path");
  requireSource(path.isAbsolute(executable.path) && /^[a-f0-9]{64}$/u.test(executable.sha256), "tool_identity");
  await noLinks(executable.path);
  const toolStat = await fs.stat(executable.path);
  requireSource(toolStat.isFile() && toolStat.size <= 134217728 && sourceSha256(await fs.readFile(executable.path)) === executable.sha256, "tool_identity");
  const root = selection.repositoryRoot, gitDir = path.join(root, ".git");
  await noLinks(root); await noLinks(gitDir);
  requireSource((await fs.lstat(gitDir)).isDirectory(), "unsupported_repository");
  for (const relative of ["commondir", "gitdir", "shallow", "config.worktree", "info/grafts", "objects/info/alternates", "objects/info/http-alternates"]) {
    requireSource(!(await fs.lstat(path.join(gitDir, relative)).then(() => true, e => {
      if (e.code === "ENOENT") return false; throw e;
    })), "unsupported_repository");
  }
  const configPath = path.join(gitDir, "config"); await noLinks(configPath);
  requireSource((await fs.stat(configPath)).size <= 65536, "unsupported_repository");
  let visited = 0;
  async function auditStore(directory: string): Promise<void> {
    assertActive(request);
    const st = await fs.lstat(directory);
    requireSource(!st.isSymbolicLink() && ++visited <= 100000 && !directory.toLowerCase().endsWith(".promisor"), "unsupported_repository");
    if (st.isDirectory()) for (const name of await fs.readdir(directory)) await auditStore(path.join(directory, name));
    else requireSource(st.isFile(), "unsupported_repository");
  }
  await auditStore(path.join(gitDir, "objects"));

  async function git(args: string[], limit: number, input = Buffer.alloc(0)): Promise<Buffer> {
    assertActive(request);
    const flags = ["--no-optional-locks", "--no-pager", "--no-replace-objects", "--literal-pathspecs",
      `--git-dir=${gitDir}`, `--work-tree=${root}`, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
      "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "protocol.allow=never"];
    const nullFile = process.platform === "win32" ? "NUL" : "/dev/null";
    const env: NodeJS.ProcessEnv = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      PATH: "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_SYSTEM: nullFile, GIT_CONFIG_GLOBAL: nullFile,
      GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0", GIT_ATTR_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0", GIT_PROTOCOL_FROM_USER: "0" };
    const record: GitProcessRecord = { command: args[0]!, pid: null, exitCode: null, terminationRequested: false,
      closeObserved: false, stdoutBytes: 0, stderrBytes: 0 };
    audit.records.push(record);
    return new Promise<Buffer>((resolve, reject) => {
      let refusal: CommittedSourceErrorCode | undefined;
      const chunks: Buffer[] = [];
      const child = spawn(executable.path, [...flags, ...args], { cwd: root, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      const stop = (code: CommittedSourceErrorCode) => { refusal ??= code; record.terminationRequested = true; child.kill(); };
      const abort = () => stop("cancelled");
      const timer = setTimeout(() => stop("expired"), Math.max(1, Math.min(5000, request.deadlineMonotonicMs - performance.now())));
      request.signal.addEventListener("abort", abort, { once: true });
      child.once("spawn", () => { record.pid = child.pid ?? null; audit.opened++; audit.active++; if (request.signal.aborted) stop("cancelled"); });
      child.once("error", () => { refusal ??= "git_failed"; });
      child.stdout.on("data", (chunk: Buffer) => { record.stdoutBytes += chunk.length;
        if (record.stdoutBytes > limit) stop("byte_limit"); else chunks.push(Buffer.from(chunk)); });
      child.stderr.on("data", (chunk: Buffer) => { record.stderrBytes += chunk.length; if (record.stderrBytes > 65536) stop("git_failed"); });
      child.stdin.on("error", () => undefined);
      child.once("close", code => {
        clearTimeout(timer); request.signal.removeEventListener("abort", abort); child.stdin.destroy();
        record.closeObserved = true; record.exitCode = code;
        if (record.pid !== null) { audit.closed++; audit.active--; }
        if (request.signal.aborted) refusal = "cancelled";
        else if (performance.now() >= request.deadlineMonotonicMs) refusal = "expired";
        if (refusal) reject(new CommittedSourceError(refusal));
        else if (code !== 0) reject(new CommittedSourceError("git_failed"));
        else resolve(Buffer.concat(chunks));
      });
      child.stdin.end(input);
    });
  }
  const config = (await git(["config", "--local", "--no-includes", "--null", "--list"], 131072)).toString("utf8");
  for (const record of config.split("\0").filter(Boolean)) {
    const [key, ...value] = record.split("\n");
    requireSource(!/^(?:include|includeif|extensions|filter|credential|protocol|url|http|https)\./iu.test(key!) &&
      !/^core\.(?:worktree|fsmonitor|hookspath|sshcommand|gitproxy|alternaterefscommand)$/iu.test(key!) &&
      !/^remote\..*\.(?:promisor|partialclonefilter)$/iu.test(key!) &&
      !(key === "core.bare" && value.join("\n") !== "false"), "unsupported_repository");
  }
  requireSource((await git(["rev-parse", "--show-object-format"], 64)).toString("ascii").trim() === "sha1", "unsupported_repository");
  async function object(id: string, type: "commit" | "tree" | "blob", max: number): Promise<Buffer> {
    const query = Buffer.from(id + "\n", "ascii");
    const header = (await git(["cat-file", "--batch-check"], 256, query)).toString("ascii").trim();
    requireSource(header !== `${id} missing`, "missing_source");
    const match = /^([a-f0-9]{40}) (commit|tree|blob) ([0-9]+)$/u.exec(header);
    requireSource(match && match[1] === id && match[2] === type, "invalid_identity");
    const size = Number(match[3]); requireSource(Number.isSafeInteger(size) && size <= max, "byte_limit");
    const raw = await git(["cat-file", "--batch"], max + 256, query), end = raw.indexOf(10);
    requireSource(end > 0 && raw.subarray(0, end).toString("ascii") === header && raw.length === end + 1 + size + 1 && raw.at(-1) === 10, "invalid_identity");
    const bytes = Buffer.from(raw.subarray(end + 1, -1));
    requireSource(gitObjectOid(type, bytes) === id, "invalid_identity"); return bytes;
  }
  const commit = await object(selection.commitOid, "commit", 1048576);
  requireSource(/^tree ([a-f0-9]{40})\n/u.exec(commit.toString("utf8"))?.[1] === selection.treeOid, "invalid_identity");
  let current = selection.treeOid;
  const parts = selection.relativePath.split("/");
  for (let depth = 0; depth < parts.length; depth++) {
    const raw = await object(current, "tree", 2097152), entries = new Map<string, { name: string; mode: string; oid: string }>();
    let at = 0;
    while (at < raw.length) {
      const space = raw.indexOf(32, at), nul = raw.indexOf(0, space + 1);
      requireSource(space > at && nul > space && nul + 21 <= raw.length, "invalid_identity");
      const mode = raw.subarray(at, space).toString("ascii"), name = decode(raw.subarray(space + 1, nul));
      requireSource(!name.includes("/") && !entries.has(name.toLowerCase()), "unsupported_repository");
      entries.set(name.toLowerCase(), { mode, name, oid: raw.subarray(nul + 1, nul + 21).toString("hex") }); at = nul + 21;
    }
    const entry = entries.get(parts[depth]!.toLowerCase());
    requireSource(entry && entry.name === parts[depth], "missing_source");
    requireSource(entry.mode === (depth === parts.length - 1 ? "100644" : "40000"), "unsupported_content");
    current = entry.oid;
  }
  if (selection.expectedBlobOid !== undefined) requireSource(current === selection.expectedBlobOid, "invalid_identity");
  const bytes = await object(current, "blob", request.maxSourceBytes), text = decode(bytes);
  requireSource(!text.replace(/^\uFEFF/u, "").startsWith("version https://git-lfs.github.com/spec/v1"), "unsupported_content");
  assertActive(request);
  return { text, sourceBytes: bytes.length, sourceSha256: sourceSha256(bytes), blobOid: current };
}
