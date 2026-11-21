import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export type SqliteStorageFailure =
  | "SQLITE_OWNER_CONFLICT" | "SQLITE_OWNER_UNAVAILABLE" | "SQLITE_UNSAFE_PATH"
  | "SQLITE_PRIMARY_CHANGED" | "SQLITE_PRIMARY_INVALID" | "SQLITE_PUBLICATION_FAILED" | "SQLITE_RESTART_REQUIRED"
  | "SQLITE_PROFILE_MISMATCH";

export class SqliteStorageError extends Error {
  constructor(readonly code: SqliteStorageFailure, cause?: unknown) {
    super(code, { cause });
    this.name = "SqliteStorageError";
  }
}

type FileStat = fs.BigIntStats;
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const stat = (file: string) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const fileId = (info: FileStat) => {
  if (!info.dev || !info.ino) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
  return String(info.dev) + ":" + String(info.ino);
};
function checkedFile(file: string): FileStat | undefined {
  const info = stat(file);
  if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n)) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
  return info;
}

function segments(directory: string): string[] {
  const chain = [directory];
  for (let current = directory; path.dirname(current) !== current;) {
    current = path.dirname(current);
    chain.unshift(current);
  }
  return chain;
}

/** Fixed metadata-only Windows probe. Paths travel through stdin, never script interpolation. */
function assertWindowsPaths(files: string[], checkVolume = false) {
  if (process.platform !== "win32") throw new SqliteStorageError("SQLITE_OWNER_UNAVAILABLE");
  const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference='Stop'",
    "[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)",
    "$spec=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())",
    "foreach($p in $spec.paths){ $x=Get-Item -LiteralPath $p -Force; if($x.Attributes -band [IO.FileAttributes]::ReparsePoint){exit 3} }",
    "if($spec.volume){$d=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($spec.paths[0]));if($d.DriveType -ne 'Fixed' -or $d.DriveFormat -ne 'NTFS'){exit 4}}",
  ].join("; ");
  const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    input: Buffer.from(JSON.stringify({paths:files,volume:checkVolume})), windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024,
  });
  if (result.status !== 0 || result.error) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
}

function safePath(input: string) {
  if (process.platform !== "win32") throw new SqliteStorageError("SQLITE_OWNER_UNAVAILABLE");
  const resolved = path.resolve(input);
  const ending = path.basename(resolved);
  if (!/^[a-z]:[\\/]/iu.test(resolved) || /[:\x00-\x1f]/u.test(resolved.slice(2)) ||
      !ending || resolved.slice(3).split(/[\\/]/u).some(part => /[. ]$/u.test(part) ||
        /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(part)) ||
      ending.toLowerCase().endsWith(".contextforge-pending")) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
  return resolved;
}

function ensureDirectory(directory: string) {
  const chain = segments(directory);
  // Examine an existing prefix before attempting creation through it.
  const existing = chain.filter(file => stat(file) !== undefined);
  for (const file of existing) {
    const info = stat(file);
    if (!info?.isDirectory() || info.isSymbolicLink()) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
  }
  assertWindowsPaths(existing, true);
  for (const file of chain) {
    if (!stat(file)) {
      try { fs.mkdirSync(file); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    const info = stat(file);
    if (!info?.isDirectory() || info.isSymbolicLink()) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
  }
  const canonical = fs.realpathSync.native(directory);
  if (canonical !== directory) assertWindowsPaths(segments(canonical), true);
  return canonical;
}

async function acquire(directory: string, primaryName: string) {
  const info = stat(directory);
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
  const identity = fileId(info);
  const pipe = "\\\\.\\pipe\\contextforge-sqlite-" + digest(identity + "\0" + primaryName.toLowerCase());
  const listener = net.createServer(socket => socket.destroy());
  let valid = false;
  listener.on("error", () => { valid = false; });
  listener.on("close", () => { valid = false; });
  await new Promise<void>((resolve, reject) => {
    listener.once("error", (error: NodeJS.ErrnoException) => {
      reject(new SqliteStorageError(error.code === "EADDRINUSE" ? "SQLITE_OWNER_CONFLICT" : "SQLITE_OWNER_UNAVAILABLE", error));
    });
    listener.listen({path:pipe,exclusive:true}, () => {
      valid = true;
      listener.unref();
      resolve();
    });
  });
  const assertOwner = () => {
    if (!valid || !listener.listening) throw new SqliteStorageError("SQLITE_OWNER_UNAVAILABLE");
    const current = stat(directory);
    if (!current?.isDirectory() || current.isSymbolicLink() || fileId(current) !== identity) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
  };
  const release = () => {
    valid = false;
    return new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  };
  return { assertOwner, release };
}

export type SqlitePublicationPhase =
  | "before-create" | "partial-write" | "before-sync" | "after-sync" | "before-replace" | "after-replace" | "recovery";
export type SqlitePublicationHook = (phase: SqlitePublicationPhase) => void;

type Generation = { id: string; sha: string };
function readGeneration(file: string, expectedLength?: number) {
  const before = checkedFile(file);
  if (!before) return { bytes: null, generation: null };
  const fd = fs.openSync(file, "r");
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (fileId(opened) !== fileId(before) || opened.nlink !== 1n) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
    let bytes: Buffer;
    if (expectedLength === undefined) {
      bytes = fs.readFileSync(fd);
    } else {
      if (opened.size !== BigInt(expectedLength)) throw new SqliteStorageError("SQLITE_PROFILE_MISMATCH");
      bytes = Buffer.alloc(expectedLength);
      if (fs.readSync(fd, bytes, 0, expectedLength, 0) !== expectedLength) throw new SqliteStorageError("SQLITE_PROFILE_MISMATCH");
    }
    const after = checkedFile(file);
    if (!after || fileId(after) !== fileId(opened) || BigInt(bytes.length) !== after.size || opened.mtimeNs !== after.mtimeNs) {
      throw new SqliteStorageError("SQLITE_PRIMARY_CHANGED");
    }
    return { bytes, generation: { id: fileId(after), sha: digest(bytes) } };
  } finally { fs.closeSync(fd); }
}

export class SqliteWriter {
  private expected: Generation | null = null;
  private constructor(
    readonly primary: string,
    private readonly assertOwner: () => void,
    private readonly releaseOwner: () => Promise<void>,
    private finishCreation?: () => Promise<void>,
  ) {}

  static async open(configured: string) {
    const file = safePath(configured);
    const directory = ensureDirectory(path.dirname(file));
    const candidate = path.join(directory,path.basename(file));
    const canonical = () => checkedFile(candidate) ? fs.realpathSync.native(candidate) : undefined;
    // Serialize the creation of names that have no OS canonical spelling yet.
    // An NTFS alias can resolve only after its target is initially published.
    const creation = canonical() === undefined ? await acquire(directory, ":creation:") : undefined;
    let owner: Awaited<ReturnType<typeof acquire>> | undefined;
    try {
      const existing = canonical();
      const primary = existing ?? candidate;
      if (path.dirname(primary).toLowerCase() !== directory.toLowerCase()) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
      owner = await acquire(directory,path.basename(primary));
      owner.assertOwner();
      if (canonical() !== existing) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
      if (existing) assertWindowsPaths([...segments(directory),primary]);
      if (existing) await creation?.release();
      return new SqliteWriter(primary, owner.assertOwner, owner.release, existing ? undefined : creation?.release);
    } catch (error) {
      await owner?.release();
      await creation?.release();
      throw error;
    }
  }

  async release() {
    try { await this.finishCreation?.(); }
    finally { await this.releaseOwner(); }
  }

  private get pending() {
    const name = digest(path.basename(this.primary).toLowerCase());
    return path.join(path.dirname(this.primary), "." + name + ".contextforge-pending");
  }

  assertLease(): void { this.assertOwner(); }

  /** Check the profile identity under the same lease as the primary database. */
  profileIdentity(localProfile: boolean): string | null {
    this.assertOwner();
    const directory = path.dirname(this.primary);
    const marker = path.join(directory, ".contextforge-unified-local-v1");
    const metadata = checkedFile(marker);
    if (!localProfile) {
      if (metadata) throw new SqliteStorageError("SQLITE_PROFILE_MISMATCH");
      return null;
    }
    if (metadata) {
      assertWindowsPaths([...segments(directory), marker]);
      this.assertOwner();
      const value = readGeneration(marker, 64).bytes?.toString("latin1");
      if (!value || !/^[0-9a-f]{64}$/u.test(value) || !checkedFile(this.primary)) {
        throw new SqliteStorageError("SQLITE_PROFILE_MISMATCH");
      }
      return value;
    }
    // A preexisting primary or abandoned work without a marker cannot be adopted.
    if (fs.readdirSync(directory).length) throw new SqliteStorageError("SQLITE_PROFILE_MISMATCH");
    const value = randomBytes(32).toString("hex");
    const fd = fs.openSync(marker, "wx", 0o600);
    try {
      fs.writeFileSync(fd, value, "ascii");
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    this.assertOwner();
    return value;
  }

  load() {
    this.assertOwner();
    const loaded = readGeneration(this.primary);
    this.expected = loaded.generation;
    return loaded.bytes;
  }

  recover(hook?: SqlitePublicationHook) {
    this.assertPrimary();
    hook?.("recovery");
    const leftover = checkedFile(this.pending);
    if (!leftover) return;
    assertWindowsPaths([...segments(path.dirname(this.primary)),this.pending]);
    this.assertOwner();
    const current = checkedFile(this.pending);
    if (!current || fileId(leftover) !== fileId(current)) throw new SqliteStorageError("SQLITE_UNSAFE_PATH");
    fs.unlinkSync(this.pending);
  }

  assertPrimary() {
    this.assertOwner();
    const { generation } = readGeneration(this.primary);
    if (generation?.id !== this.expected?.id || generation?.sha !== this.expected?.sha) throw new SqliteStorageError("SQLITE_PRIMARY_CHANGED");
  }

  publish(image: Buffer, validate: (bytes: Buffer) => void, hook?: SqlitePublicationHook) {
    this.assertPrimary();
    let fd: number | undefined;
    let created: string | undefined;
    try {
      hook?.("before-create");
      const handle = fs.openSync(this.pending,"wx+",0o600);
      fd = handle;
      created = fileId(fs.fstatSync(handle,{bigint:true}));
      const writeRange = (start: number, end: number) => {
        for (let position = start; position < end;) {
          const wrote = fs.writeSync(handle,image,position,end-position,position);
          if (wrote <= 0) throw new SqliteStorageError("SQLITE_PUBLICATION_FAILED");
          position += wrote;
        }
      };
      const middle = Math.floor(image.length / 2);
      writeRange(0,middle);
      hook?.("partial-write");
      writeRange(middle,image.length);
      const verified = Buffer.alloc(image.length);
      for (let position = 0; position < verified.length;) {
        const count = fs.readSync(fd,verified,position,verified.length-position,position);
        if (count <= 0) throw new SqliteStorageError("SQLITE_PUBLICATION_FAILED");
        position += count;
      }
      if (!verified.equals(image) || fs.fstatSync(fd).size !== image.length) throw new SqliteStorageError("SQLITE_PUBLICATION_FAILED");
      validate(verified);
      hook?.("before-sync");
      fs.fsyncSync(fd);
      hook?.("after-sync");
      fs.closeSync(fd);
      fd = undefined;
      const files = [...segments(path.dirname(this.primary)),this.pending];
      if (checkedFile(this.primary)) files.push(this.primary);
      assertWindowsPaths(files);
      hook?.("before-replace");
      this.assertPrimary();
      const prepared = readGeneration(this.pending);
      if (prepared.generation?.id !== created || prepared.generation?.sha !== digest(verified)) throw new SqliteStorageError("SQLITE_PUBLICATION_FAILED");
      // Both paths have the same parent. Never remove the previous primary.
      fs.renameSync(this.pending,this.primary);
      hook?.("after-replace");
      this.assertOwner();
      const published = readGeneration(this.primary);
      if (published.generation?.id !== created || published.generation?.sha !== prepared.generation?.sha) throw new SqliteStorageError("SQLITE_PUBLICATION_FAILED");
      this.expected = published.generation;
      if (this.finishCreation) {
        // Keep a failed release observable on close and prevent an unhandled rejection.
        const closing = this.finishCreation();
        this.finishCreation = () => closing;
        void closing.catch(() => {});
      }
    } catch (cause) {
      throw new SqliteStorageError("SQLITE_PUBLICATION_FAILED",cause);
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* Leave pending for next owner. */ } }
      // If there is a failure, leave the known pending slot for authenticated
      // recovery. In particular, never unlink an unexpected path during errors.
    }
  }
}
