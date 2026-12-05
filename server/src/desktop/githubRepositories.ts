import { z } from "zod";
import type { DesktopGitHubLink, DesktopGitHubOrigin, DesktopGitHubRepositoryView, GitHubRepositoryFailure,
  GitHubRepositoryName, GitHubRepositoryReply } from "../../../packages/shared/src/desktopGithubRepository.js";
import type { SqliteStorageAdapter } from "../storage/SqliteStorageAdapter.js";
import { GitReadError } from "./gitReadSnapshot.js";
import { ProjectAccessError, type createProjectAccess } from "./projectAccess.js";

const repositoryName = z.object({
  owner: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38})$/iu),
  repo: z.string().regex(/^[a-z0-9_.-]{1,100}$/iu).refine(value => value !== "." && value !== ".."),
});
const projectId = z.number().int().positive().safe();
const commands = z.union([
  z.object({ projectId, action: z.enum(["inspect", "link_origin", "refresh", "unlink"]) }).strict(),
  repositoryName.extend({ projectId, action: z.literal("link_manual") }).strict(),
]);
const metadata = repositoryName.extend({
  defaultBranch: z.string().trim().min(1).max(255).regex(/^[^\x00-\x20\x7f]+$/u),
  language: z.string().max(80).regex(/^[^\x00-\x1f\x7f]*$/u).nullable(),
  lastCheckedAt: z.string().datetime(),
}).strict();
type StoredLink = z.infer<typeof metadata>;
const storageKey = (id: number) => `desktop_github_repo_link:${id}`;

class RepositoryFailure extends Error {
  constructor(readonly kind: GitHubRepositoryFailure) { super(kind); }
}

function normalizedName(owner: string, repo: string) {
  const parsed = repositoryName.safeParse({ owner, repo: repo.replace(/\.git$/iu, "") });
  return parsed.success ? parsed.data : null;
}

export function parseDesktopGitHubOrigin(raw: string): GitHubRepositoryName | null {
  if (raw.length > 4096 || /[\s\\\x00-\x1f\x7f]/u.test(raw)) return null;
  const scp = /^git@github\.com:([^/]+)\/([^/]+)$/iu.exec(raw);
  if (scp) return normalizedName(scp[1], scp[2]);
  const url = /^(https|ssh):\/\/[^/?#]+(\/[^?#]+)(?:[?#].*)?$/iu.exec(raw);
  if (!url) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.hostname !== "github.com" || parsed.pathname !== url[2]) return null;
    if (parsed.protocol === "https:" ? parsed.port !== ""
      : parsed.username !== "git" || Boolean(parsed.password) || (parsed.port !== "" && parsed.port !== "22")) return null;
    const [, owner, repo, extra] = parsed.pathname.split("/");
    return owner && repo && extra === undefined ? normalizedName(owner, repo) : null;
  } catch { return null; }
}

function publicLink(value: StoredLink): DesktopGitHubLink {
  const fullName = `${value.owner}/${value.repo}`;
  return { ...value, fullName, htmlUrl: `https://github.com/${fullName}`, visibility: "public" };
}

async function fetchMetadata(name: GitHubRepositoryName, signal: AbortSignal): Promise<StoredLink> {
  const url = `https://api.github.com/repos/${encodeURIComponent(name.owner)}/${encodeURIComponent(name.repo)}`;
  try {
    const response = await fetch(url, { method: "GET", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
      headers: { Accept: "application/vnd.github+json", "User-Agent": "ContextForge-Desktop", "X-GitHub-Api-Version": "2022-11-28" } });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      if (response.status === 429 || (response.status === 403 && response.headers.get("X-RateLimit-Remaining") === "0")) {
        throw new RepositoryFailure("rate_limited");
      }
      if (response.status === 404 || response.status === 403) throw new RepositoryFailure("not_public_or_missing");
      throw new RepositoryFailure("network_error");
    }
    const reader = response.body.getReader(), chunks = [];
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 128 * 1024) { await reader.cancel(); throw new RepositoryFailure("network_error"); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (data?.private === true || ["private", "internal"].includes(data?.visibility)) throw new RepositoryFailure("private_unsupported");
    if (data?.private !== false) throw new RepositoryFailure("network_error");
    const result = metadata.safeParse({ owner: data.owner?.login, repo: data.name, defaultBranch: data.default_branch,
      language: data.language ?? null, lastCheckedAt: new Date().toISOString() });
    if (!result.success || result.data.owner.toLowerCase() !== name.owner.toLowerCase() ||
        result.data.repo.toLowerCase() !== name.repo.toLowerCase()) throw new RepositoryFailure("network_error");
    return result.data;
  } catch (error) {
    throw error instanceof RepositoryFailure ? error : new RepositoryFailure("network_error");
  }
}

interface AdmittedProject { localPath: string; storageId: number; assertCurrent: () => Promise<void>; }

export function createDesktopGitHubRepositories(db: SqliteStorageAdapter, access: ReturnType<typeof createProjectAccess>,
  resolveProject: (projectId: number) => AdmittedProject) {
  const mutations = new Map<number, AbortController>();
  const issueReads = new Map<number, AbortController>();

  function revoke() {
    for (const controller of mutations.values()) controller.abort();
    for (const controller of issueReads.values()) controller.abort("access_denied");
  }

  async function withLinkedRepository<T>(sessionId: number, read: (name: GitHubRepositoryName, signal: AbortSignal) => Promise<T>):
    Promise<T | { kind: "access_denied" | "not_linked" | "link_changed" | "unavailable" | "busy" }> {
    const controller = new AbortController();
    let project: AdmittedProject | undefined;
    try {
      project = resolveProject(sessionId);
      await project.assertCurrent();
      if (mutations.has(project.storageId) || issueReads.has(project.storageId)) return { kind: "busy" };
      issueReads.set(project.storageId, controller);
      const key = storageKey(project.storageId);
      const current = metadata.safeParse(await db.getSettingValue(key, null));
      await project.assertCurrent();
      if (controller.signal.aborted) return { kind: controller.signal.reason };
      if (!current.success) return { kind: "not_linked" };
      const result = await read(current.data, controller.signal);
      const after = metadata.safeParse(await db.getSettingValue(key, null));
      await project.assertCurrent();
      if (controller.signal.aborted) return { kind: controller.signal.reason };
      if (!after.success || after.data.owner !== current.data.owner || after.data.repo !== current.data.repo) return { kind: "link_changed" };
      return result;
    } catch (error) {
      if (error instanceof ProjectAccessError) return { kind: "access_denied" };
      if (controller.signal.aborted) return { kind: controller.signal.reason };
      return { kind: "unavailable" };
    } finally {
      if (project && issueReads.get(project.storageId) === controller) issueReads.delete(project.storageId);
    }
  }

  async function localGit(project: AdmittedProject): Promise<Omit<DesktopGitHubRepositoryView, "linked" | "projectId">> {
    let origin: DesktopGitHubOrigin = { kind: "unavailable" };
    try {
      const { head, urls } = await access.readProjectGitOrigin(project.localPath);
      if (head.state === "missing" || head.state === "unsupported") return { git: head.state,
        currentBranch: null, detached: false, origin: { kind: "unavailable" } };
      const repository = urls.length === 1 ? parseDesktopGitHubOrigin(urls[0]) : null;
      origin = repository ? { kind: "github", repository } : { kind: urls.length ? "unsupported" : "missing" };
      return { git: "ready", currentBranch: head.state === "branch" ? head.branch : null,
        detached: head.state === "detached", origin };
    } catch (error) {
      await project.assertCurrent();
      const git = error instanceof GitReadError && (error.code === "unavailable" || error.code === "unsupported")
        ? error.code : "read_error";
      return { git, currentBranch: null, detached: false, origin };
    }
  }

  async function run(raw: unknown): Promise<GitHubRepositoryReply> {
    const input = commands.safeParse(raw);
    if (!input.success) return { kind: "invalid_repository" };
    const command = input.data;
    const controller = new AbortController();
    const mutable = command.action !== "inspect";
    const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(5900)]);
    let project: AdmittedProject | undefined;
    try {
      project = resolveProject(command.projectId);
      await project.assertCurrent();
      if (mutable) {
        if (mutations.has(project.storageId)) return { kind: "busy" };
        mutations.set(project.storageId, controller);
        issueReads.get(project.storageId)?.abort("link_changed");
      }
      const assertCurrent = async () => {
        await project!.assertCurrent();
        if (deadline.aborted) throw new RepositoryFailure(controller.signal.aborted ? "access_denied" : "unavailable");
      };
      const stored = metadata.safeParse(await db.getSettingValue(storageKey(project.storageId), null));
      const local = await localGit(project);
      await assertCurrent();
      const view: DesktopGitHubRepositoryView = { ...local, projectId: command.projectId,
        linked: stored.success ? publicLink(stored.data) : null };
      if (command.action === "inspect") return { kind: "ready", view };
      let updated: StoredLink | null = null;
      if (command.action !== "unlink") {
        let name: GitHubRepositoryName;
        if (command.action === "link_manual") {
          const parsed = normalizedName(command.owner, command.repo);
          if (!parsed) return { kind: "invalid_repository" };
          name = parsed;
        } else if (command.action === "refresh") {
          if (!view.linked) return { kind: "not_linked" };
          name = view.linked;
        } else {
          if (local.origin.kind !== "github") return { kind: local.origin.kind === "missing" ? "no_origin" : "unsupported_origin" };
          name = local.origin.repository;
        }
        updated = await fetchMetadata(name, deadline);
        await assertCurrent();
        if (command.action === "link_origin") {
          const currentGit = await localGit(project);
          if (currentGit.origin.kind !== "github" || currentGit.origin.repository.owner !== name.owner ||
              currentGit.origin.repository.repo !== name.repo) return { kind: "origin_changed" };
          Object.assign(view, currentGit);
        }
      }
      await db.saveDesktopGitHubRepositoryLink(storageKey(project.storageId), updated, assertCurrent);
      await assertCurrent();
      return { kind: "ready", view: { ...view, linked: updated && publicLink(updated) } };
    } catch (error) {
      try { await project?.assertCurrent(); } catch { return { kind: "access_denied" }; }
      if (error instanceof ProjectAccessError || controller.signal.aborted) return { kind: "access_denied" };
      if (error instanceof RepositoryFailure) return { kind: error.kind };
      return { kind: "storage_error" };
    } finally {
      if (project && mutations.get(project.storageId) === controller) mutations.delete(project.storageId);
    }
  }
  return { run, revoke, withLinkedRepository };
}
