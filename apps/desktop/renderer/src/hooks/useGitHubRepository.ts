import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopGitHubRepositoryView, GitHubRepositoryCommand, GitHubRepositoryFailure } from "../../../../../packages/shared/src/desktopGithubRepository.js";
import { getProjects } from "../api/client";
import type { Project } from "../types";

type Command = { action: Exclude<GitHubRepositoryCommand["action"], "link_manual"> }
  | { action: "link_manual"; owner: string; repo: string };

export function useGitHubRepository() {
  const bridge = window.contextforge?.githubRepository;
  const backend = window.contextforge?.readonlyBackend;
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [view, setView] = useState<DesktopGitHubRepositoryView | null>(null);
  const [action, setAction] = useState<GitHubRepositoryCommand["action"] | "projects" | null>("projects");
  const [failure, setFailure] = useState<GitHubRepositoryFailure | null>(null);
  const [completed, setCompleted] = useState<GitHubRepositoryCommand["action"] | null>(null);
  const selected = useRef<number | null>(null);
  const sequence = useRef(0);

  const request = useCallback(async (id: number, command: Command) => {
    const operation = ++sequence.current;
    setAction(command.action);
    setFailure(null);
    setCompleted(null);
    try {
      const result = await bridge?.request({ projectId: id, ...command });
      if (sequence.current !== operation || selected.current !== id) return;
      if (result?.kind === "ready" && result.view.projectId === id) {
        setView(result.view);
        setCompleted(command.action);
      } else {
        const error = result && result.kind !== "ready" ? result.kind : "unavailable";
        if (error === "access_denied" || error === "unavailable") setView(null);
        setFailure(error);
      }
    } catch {
      if (sequence.current === operation) { setView(null); setFailure("unavailable"); }
    } finally { if (sequence.current === operation) setAction(null); }
  }, [bridge]);

  const select = useCallback((id: number | null) => {
    ++sequence.current;
    selected.current = id;
    setSelectedId(id);
    setView(null);
    setFailure(null);
    setCompleted(null);
    if (id !== null) void request(id, { action: "inspect" });
    else setAction(null);
  }, [request]);

  const reload = useCallback(async (accessChanged = false) => {
    const operation = ++sequence.current;
    const previous = selected.current;
    setAction("projects");
    setFailure(null);
    setCompleted(null);
    if (accessChanged) setView(null);
    try {
      const next = await getProjects();
      if (sequence.current !== operation) return;
      setProjects(next);
      if (previous !== null && next.some(project => project.id === previous)) select(previous);
      else if (previous !== null && accessChanged) {
        select(null);
        setFailure("access_denied");
      } else select(next[0]?.id ?? null);
    } catch {
      if (sequence.current === operation) {
        setProjects([]);
        select(null);
        setFailure("unavailable");
      }
    }
  }, [select]);

  useEffect(() => {
    void reload();
    const unsubscribe = bridge?.onProjectAccessChanged(() => { void reload(true); });
    const desktop = backend?.onState(status => {
      if (status.state === "ready") void reload(true);
      else {
        ++sequence.current;
        setView(null);
        setProjects([]);
        setFailure("unavailable");
        setAction(null);
      }
    });
    return () => { ++sequence.current; unsubscribe?.(); desktop?.(); };
  }, [backend, bridge, reload]);

  return { projects, selectedId, view, action, failure, completed, select, reload,
    run: (command: Command) => selected.current !== null && request(selected.current, command) };
}
