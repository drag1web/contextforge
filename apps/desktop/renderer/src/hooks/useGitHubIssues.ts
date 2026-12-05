import { useLayoutEffect, useRef, useState } from "react";
import type { DesktopGitHubIssue, DesktopGitHubIssueDraft, DesktopGitHubIssueState, DesktopGitHubIssuesFailure } from "../../../../../packages/shared/src/desktopGitHubIssues.js";

type Target = { projectId: number; owner: string; repo: string };
type Page = { issues: DesktopGitHubIssue[]; hasNext: boolean; number: number };
const isFailure = (kind: string): kind is DesktopGitHubIssuesFailure => !["listed", "imported", "opened"].includes(kind);

export function useGitHubIssues(target: Target | null, onImport: (projectId: number, draft: DesktopGitHubIssueDraft) => boolean) {
  const scope = target && `${target.projectId}:${target.owner}/${target.repo}`;
  const request = useRef<object | null>(null);
  const [view, setView] = useState<{ scope: string; page?: Page; action?: "list" | "import"; error?: DesktopGitHubIssuesFailure | "draft_unavailable" }>({ scope: "" });
  const [selection, select] = useState<number | null>(null);
  const current = view.scope === scope ? view : null;

  useLayoutEffect(() => {
    function invalidate() { request.current = null; setView({ scope: "" }); select(null); }
    invalidate();
    const unsubscribe = window.contextforge?.githubRepository?.onProjectAccessChanged(invalidate);
    return () => { request.current = null; unsubscribe?.(); };
  }, [scope]);

  async function load(state: DesktopGitHubIssueState, pageNumber: number, text: string, labelText: string) {
    if (!target || !scope || request.current) return;
    const ticket = {};
    request.current = ticket;
    select(null);
    setView({ scope, action: "list" });
    try {
      const reply = await window.contextforge?.githubIssues?.request({ ...target, action: "list", state, page: pageNumber });
      if (request.current !== ticket) return;
      if (reply?.kind !== "listed") {
        setView({ scope, error: reply && isFailure(reply.kind) ? reply.kind : "unavailable" });
        return;
      }
      const query = text.trim().toLowerCase();
      const labels = labelText.toLowerCase().split(",").map(label => label.trim()).filter(Boolean);
      const issues = reply.issues.filter(issue => {
        const searchable = `${issue.title}\n${issue.body ?? ""}`.toLowerCase();
        return (!query || searchable.includes(query) || `#${issue.source.number}` === query) &&
          labels.every(label => issue.labels.some(name => name.toLowerCase() === label));
      });
      setView({ scope, page: { issues, hasNext: reply.hasNext, number: pageNumber } });
    } catch { if (request.current === ticket) setView({ scope, error: "unavailable" }); }
    finally { if (request.current === ticket) request.current = null; }
  }

  const page = current?.page;
  const selectedIssue = page?.issues.find(issue => issue.source.number === selection) ?? page?.issues[0];

  async function importIssue() {
    if (!target || !scope || !page || !selectedIssue || request.current) return;
    const ticket = {};
    request.current = ticket;
    setView({ scope, page, action: "import" });
    try {
      const reply = await window.contextforge?.githubIssues?.request({ ...target, action: "import", number: selectedIssue.source.number });
      if (request.current !== ticket) return;
      if (reply?.kind === "imported") {
        const opened = onImport(target.projectId, reply.draft);
        if (request.current === ticket) setView({ scope, page, ...(opened ? {} : { error: "draft_unavailable" }) });
      } else {
        const error = reply && isFailure(reply.kind) ? reply.kind : "unavailable";
        setView({ scope, error, ...(!["access_denied", "not_linked", "link_changed"].includes(error) && { page }) });
      }
    } catch { if (request.current === ticket) setView({ scope, page, error: "unavailable" }); }
    finally { if (request.current === ticket) request.current = null; }
  }
  async function open(number?: number) {
    if (!target || !scope || request.current) return;
    const ticket = {};
    request.current = ticket;
    try {
      const reply = await window.contextforge?.githubIssues?.request({ ...target, action: "open", ...(number !== undefined && { number }) });
      if (request.current === ticket && reply?.kind !== "opened") {
        setView({ scope, page, error: reply && isFailure(reply.kind) ? reply.kind : "unavailable" });
      }
    } catch { if (request.current === ticket) setView({ scope, page, error: "unavailable" }); }
    finally { if (request.current === ticket) request.current = null; }
  }
  return { page, selectedIssue, select, load, importIssue, open, action: current?.action, error: current?.error };
}
