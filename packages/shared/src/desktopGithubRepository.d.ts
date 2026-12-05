export interface GitHubRepositoryName { owner: string; repo: string; }

export interface DesktopGitHubLink extends GitHubRepositoryName {
  fullName: string;
  htmlUrl: string;
  defaultBranch: string;
  visibility: "public";
  language: string | null;
  lastCheckedAt: string;
}

export type DesktopGitHubOrigin = { kind: "github"; repository: GitHubRepositoryName }
  | { kind: "missing" | "unsupported" | "unavailable" };

export interface DesktopGitHubRepositoryView {
  projectId: number;
  git: "ready" | "missing" | "unsupported" | "unavailable" | "read_error";
  currentBranch: string | null;
  detached: boolean;
  origin: DesktopGitHubOrigin;
  linked: DesktopGitHubLink | null;
}

export type GitHubRepositoryCommand = { projectId: number; action: "inspect" | "link_origin" | "refresh" | "unlink" | "open" }
  | { projectId: number; action: "link_manual"; owner: string; repo: string };

export type GitHubRepositoryFailure = "access_denied" | "unavailable" | "busy" | "invalid_repository"
  | "no_origin" | "unsupported_origin" | "not_linked" | "origin_changed" | "not_public_or_missing"
  | "private_unsupported" | "network_error" | "rate_limited" | "storage_error";

export type GitHubRepositoryReply = { kind: "ready"; view: DesktopGitHubRepositoryView }
  | { kind: GitHubRepositoryFailure };
