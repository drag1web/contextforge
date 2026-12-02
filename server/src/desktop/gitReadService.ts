import type { GitChangedFile, GitDiffFileSummary, GitDiffScope, GitDiffSummaryResult, GitFileChangeKind, GitStatusResult } from "../git/gitTypes.js";
import { GitReadError, validGitPath, type GitHead, type GitReadFailure, type GitReadSnapshot } from "./gitReadSnapshot.js";

type Head = Extract<GitHead, { state: "branch" | "detached" }>;
type Counts = { additions: number | null; deletions: number | null; binary: boolean };
type GitData = { kind: "ready"; status: GitStatusResult; diffSummary: GitDiffSummaryResult };
export type DesktopGitResult = GitData | { kind: "missing" | GitReadFailure };

const conflictCodes = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
const kinds: Record<string, GitFileChangeKind> = {
  A: "added", M: "modified", T: "modified", D: "deleted", R: "renamed", C: "copied", U: "unmerged", "?": "untracked",
};
const emptyCounts = { additions: null, deletions: null, binary: false };
const maxVisible = 180;

function parseStatus(text: string) {
  const entries = text.split("\0");
  const files: Record<GitDiffScope, GitChangedFile[]> = { staged: [], unstaged: [], untracked: [] };
  for (let i = 0; i < entries.length - 1; i++) {
    const entry = entries[i];
    const xy = entry.slice(0, 2), relative = entry.slice(3);
    if (entry[2] !== " " || !validGitPath(relative)) throw new GitReadError("read_error");
    const [indexStatus, workingTreeStatus] = xy;
    const originalPath = /[RC]/u.test(xy) ? entries[++i] : null;
    if (originalPath !== null && !validGitPath(originalPath ?? "")) throw new GitReadError("read_error");
    const item = (status: GitFileChangeKind) => ({ path: relative, originalPath, status, indexStatus, workingTreeStatus });
    if (xy === "??") files.untracked.push(item("untracked"));
    else if (conflictCodes.has(xy)) files.unstaged.push(item("unmerged"));
    else {
      if (indexStatus !== " ") files.staged.push(item(kinds[indexStatus] ?? "unknown"));
      if (workingTreeStatus !== " ") files.unstaged.push(item(kinds[workingTreeStatus] ?? "unknown"));
    }
  }
  return files;
}

function parseNumstat(text: string) {
  const records = text.split("\0"), stats = new Map<string, Counts>();
  for (let i = 0; i < records.length - 1; i++) {
    const fields = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/u.exec(records[i]);
    if (!fields) throw new GitReadError("read_error");
    // -z emits a rename as <counts> TAB NUL <old> NUL <new> NUL.
    const relative = fields[3] || records[i += 2];
    if (!validGitPath(relative ?? "")) throw new GitReadError("read_error");
    const binary = fields[1] === "-" || fields[2] === "-";
    stats.set(relative, { additions: binary ? null : Number(fields[1]), deletions: binary ? null : Number(fields[2]), binary });
  }
  return stats;
}

export async function collectDesktopGit(head: Head, snapshot: GitReadSnapshot): Promise<GitData> {
  const oidResult = await snapshot.git(["rev-parse", "--verify", "--quiet", "HEAD"], [0, 1]);
  const oid = oidResult.text.trim();
  if ((oid && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(oid)) || (head.state === "detached" && oid !== head.oid)) {
    throw new GitReadError("read_error");
  }

  const [index, committed, latest] = await Promise.all([
    snapshot.git(["ls-files", "-z", "--cached"]),
    oid ? snapshot.git(["ls-tree", "-r", "-z", "--name-only", oid]) : null,
    oid ? snapshot.git(["log", "-1", "--format=%cI", oid, "--"]) : null,
  ]);
  const excluded = [...new Set((index.text + (committed?.text ?? "")).split("\0"))]
    .filter(p => p && (!validGitPath(p) || snapshot.isProtected(p)));
  const paths = excluded.map(p => ":(top,literal,exclude)" + p);
  if (paths.reduce((sum, p) => sum + p.length + 3, 0) > 16000) throw new GitReadError("limited");
  const filters = ["--", ...paths];
  const diff = ["diff", "--numstat", "-z", "-M", "-l500", "--ignore-submodules=all", "--no-ext-diff", "--no-textconv"];
  const [rawStatus, staged, unstaged] = await Promise.all([
    snapshot.git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all", "-M", ...filters]),
    snapshot.git([...diff, "--cached", ...filters]),
    snapshot.git([...diff, ...filters]),
  ]);
  const buckets = parseStatus(rawStatus.text), stagedStats = parseNumstat(staged.text), unstagedStats = parseNumstat(unstaged.text);
  const all = new Map<string, GitDiffFileSummary>();
  for (const scope of ["staged", "unstaged", "untracked"] as const) {
    for (const file of buckets[scope]) {
      if (snapshot.isProtected(file.path) || (file.originalPath && snapshot.isProtected(file.originalPath))) {
        throw new GitReadError("read_error");
      }
      const counts = file.status === "unmerged" || scope === "untracked" ? emptyCounts
        : (scope === "staged" ? stagedStats : unstagedStats).get(file.path) ?? emptyCounts;
      const previous = all.get(file.path);
      if (!previous) {
        all.set(file.path, { path: file.path, originalPath: file.originalPath, status: file.status, scope, scopes: [scope], ...counts });
        continue;
      }
      previous.scopes?.push(scope);
      previous.additions = previous.additions === null && counts.additions === null ? null : (previous.additions ?? 0) + (counts.additions ?? 0);
      previous.deletions = previous.deletions === null && counts.deletions === null ? null : (previous.deletions ?? 0) + (counts.deletions ?? 0);
      previous.binary ||= counts.binary;
      if (file.originalPath) { previous.originalPath = file.originalPath; previous.status = file.status; }
    }
  }
  const allFiles = [...all.values()];
  const summary = {
    stagedCount: buckets.staged.length, unstagedCount: buckets.unstaged.length, untrackedCount: buckets.untracked.length,
    totalChanged: allFiles.length, isTruncated: allFiles.length > maxVisible,
  };
  const common = {
    isGitRepo: true, projectRoot: ".", repositoryRoot: ".", branch: head.state === "branch" ? head.branch : null,
    dirty: allFiles.length > 0, warnings: [],
  };
  const date = latest?.text.trim();
  if (date && !Number.isFinite(Date.parse(date))) throw new GitReadError("read_error");
  return {
    kind: "ready",
    status: {
      ...common, ...buckets, isDetachedHead: head.state === "detached", summary,
      latestCommit: oid && date ? { hash: oid, shortHash: oid.slice(0, 12), subject: "", author: "", date } : null,
      staged: buckets.staged.slice(0, maxVisible), unstaged: buckets.unstaged.slice(0, maxVisible), untracked: buckets.untracked.slice(0, maxVisible),
    },
    diffSummary: {
      ...common, files: allFiles.slice(0, maxVisible), generatedAt: new Date().toISOString(),
      totals: {
        filesChanged: allFiles.length,
        additions: allFiles.reduce((sum, file) => sum + (file.additions ?? 0), 0),
        deletions: allFiles.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
        binaryFiles: allFiles.filter(file => file.binary).length,
        stagedFiles: summary.stagedCount, unstagedFiles: summary.unstagedCount, untrackedFiles: summary.untrackedCount,
        isTruncated: summary.isTruncated,
      },
    },
  };
}
