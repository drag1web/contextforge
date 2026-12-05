import { z } from "zod";
import type { DesktopGitHubIssue, DesktopGitHubIssuesReply } from "../../../packages/shared/src/desktopGitHubIssues.js";
import type { GitHubRepositoryName } from "../../../packages/shared/src/desktopGithubRepository.js";
import type { createDesktopGitHubRepositories } from "./githubRepositories.js";
import { containsSensitiveTaskText, desktopGitHubIssueSource } from "../taskPacks/desktopGitHubIssueSource.js";

const positive = z.number().int().positive().safe();
const target = desktopGitHubIssueSource.omit({ number: true }).extend({ projectId: positive });
const commands = z.discriminatedUnion("action", [
  target.extend({ action: z.literal("list"), state: z.enum(["open", "closed", "all"]), page: positive }),
  target.extend({ action: z.literal("import"), number: positive }),
]);
const issue = z.object({
  number: positive, title: z.string(), body: z.string().nullable(), state: z.enum(["open", "closed"]),
  labels: z.array(z.object({ name: z.string() })), user: z.object({ login: z.string() }).nullable(),
  comments: z.number().int().nonnegative().safe(), created_at: z.string().datetime(), updated_at: z.string().datetime(),
});

function displayText(text: string, limit: number) {
  return text.replace(/\r\n?/gu, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|\p{Cf}/gu, "").trim().slice(0, limit);
}

function projectIssue(raw: unknown, name: GitHubRepositoryName): DesktopGitHubIssue | null {
  if (typeof raw === "object" && raw !== null && Object.hasOwn(raw, "pull_request")) return null;
  const source = issue.parse(raw);
  const title = displayText(source.title.replace(/[\r\n\t]/gu, " "), 500);
  const completeBody = source.body && displayText(source.body, source.body.length);
  const unavailable = completeBody && containsSensitiveTaskText(completeBody);
  const labels = source.labels.map(label => displayText(label.name.replace(/[\r\n\t]/gu, " "), 100))
    .filter(label => label && !containsSensitiveTaskText(label));
  return {
    source: { owner: name.owner, repo: name.repo, number: source.number },
    title: !title || containsSensitiveTaskText(title) ? `#${source.number}` : title,
    body: unavailable ? null : completeBody?.slice(0, 4000) || null,
    bodyStatus: unavailable ? "unavailable" : (completeBody?.length ?? 0) > 4000 ? "limited" : "complete",
    state: source.state, labels: [...new Set(labels)].slice(0, 30),
    author: source.user && /^[a-z0-9-]+(?:\[bot\])?$/iu.test(source.user.login) && source.user.login.length <= 80 ? source.user.login : null,
    commentsCount: source.comments, createdAt: source.created_at, updatedAt: source.updated_at,
  };
}

async function boundedJSON(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("missing_body");
  const reader = response.body.getReader(), chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2 * 1024 * 1024) { await reader.cancel(); throw new Error("response_limit"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createDesktopGitHubIssues(repositories: ReturnType<typeof createDesktopGitHubRepositories>) {
  return async (raw: unknown): Promise<DesktopGitHubIssuesReply> => {
    const input = commands.safeParse(raw);
    if (!input.success) return { kind: "invalid_request" };
    const command = input.data;
    return repositories.withLinkedRepository(command.projectId, async (name, signal): Promise<DesktopGitHubIssuesReply> => {
      if (command.owner !== name.owner || command.repo !== name.repo) return { kind: "link_changed" };
      const endpoint = new URL(`https://api.github.com/repos/${encodeURIComponent(name.owner)}/${encodeURIComponent(name.repo)}/issues`);
      if (command.action === "list") {
        endpoint.search = new URLSearchParams({ state: command.state, sort: "updated", direction: "desc", per_page: "30", page: String(command.page) }).toString();
      } else endpoint.pathname += `/${command.number}`;

      try {
        const response = await fetch(endpoint, { method: "GET", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
          headers: { Accept: "application/vnd.github+json", "User-Agent": "ContextForge-Desktop", "X-GitHub-Api-Version": "2022-11-28" } });
        if (response.status !== 200) {
          await response.body?.cancel();
          if (response.status === 429 || (response.status === 403 && (response.headers.get("X-RateLimit-Remaining") === "0" || response.headers.has("Retry-After")))) return { kind: "rate_limited" };
          if (response.status === 401 || response.status === 403) return { kind: "access_denied" };
          if (response.status === 404 || response.status === 410) return { kind: "not_available" };
          return { kind: "network_error" };
        }
        const data = await boundedJSON(response);
        if (command.action === "list") {
          const issues = z.array(z.unknown()).max(30).parse(data).flatMap(item => projectIssue(item, name) ?? []);
          const hasNext = /(?:^|,)\s*<[^>]+>;\s*rel="next"/iu.test(response.headers.get("Link") ?? "");
          return { kind: "listed", issues, hasNext };
        }
        const selected = projectIssue(data, name);
        if (!selected || selected.source.number !== command.number) return { kind: "not_an_issue" };
        const { source, title, body, bodyStatus } = selected;
        return { kind: "imported", draft: { source, title, body, bodyStatus } };
      } catch { return { kind: "network_error" }; }
    });
  };
}
