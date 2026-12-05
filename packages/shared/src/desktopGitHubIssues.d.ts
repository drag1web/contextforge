export interface DesktopGitHubIssueSource {
  owner: string;
  repo: string;
  number: number;
}

export interface DesktopGitHubIssueDraft {
  source: DesktopGitHubIssueSource;
  title: string;
  body: string | null;
  bodyStatus: "complete" | "limited" | "unavailable";
}

export type DesktopGitHubIssueState = "open" | "closed" | "all";

export interface DesktopGitHubIssue extends DesktopGitHubIssueDraft {
  state: Exclude<DesktopGitHubIssueState, "all">;
  labels: string[];
  author: string | null;
  commentsCount: number;
  createdAt: string;
  updatedAt: string;
}

export type DesktopGitHubIssuesCommand = { projectId: number; owner: string; repo: string } & (
  { action: "list"; state: DesktopGitHubIssueState; page: number }
  | { action: "import"; number: number }
  | { action: "open"; number?: number }
);

export type DesktopGitHubIssuesFailure = "access_denied" | "not_linked" | "link_changed" | "invalid_request" |
  "network_error" | "rate_limited" | "not_available" | "not_an_issue" | "unavailable" | "busy";

export type DesktopGitHubIssuesReply = { kind: DesktopGitHubIssuesFailure }
  | { kind: "listed"; issues: DesktopGitHubIssue[]; hasNext: boolean }
  | { kind: "imported"; draft: DesktopGitHubIssueDraft }
  | { kind: "opened" };
