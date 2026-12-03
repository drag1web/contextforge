import { useLayoutEffect, useRef, useState } from "react";

import {
  ApiRequestError,
  createProjectMemory,
  deleteProjectMemory,
  getProjectMemories,
  getWorkspaceProjects,
  updateProjectMemory,
} from "../api/client";
import type { ProjectMemory, ProjectMemoryInput } from "../types";

type MemoryState =
  | { status: "loading" | "error" | "accessUnavailable" }
  | { status: "ready"; memories: ProjectMemory[]; isSaving: boolean };

const loading: MemoryState = { status: "loading" };

async function hasLostRead(error: unknown, projectId: number) {
  // The backend uses the same error code for access denials and other failures.
  if (!(error instanceof ApiRequestError) || error.code !== "desktop_access_denied") return false;
  try {
    const workspace = await getWorkspaceProjects();
    return !workspace.projects.some(project => project.id === projectId);
  } catch {
    return false;
  }
}

export function useProjectMemory(projectId: number | null) {
  const [snapshot, setSnapshot] = useState<{ projectId: number; state: MemoryState } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const selected = useRef<{ projectId: number } | null>(null);
  const pendingWrites = useRef(new Map<number, Promise<unknown>>());
  const state = snapshot !== null && snapshot.projectId === projectId ? snapshot.state : loading;

  useLayoutEffect(() => {
    if (projectId === null) {
      setSnapshot(null);
      return;
    }

    const selection = { projectId };
    selected.current = selection;
    setSnapshot({ projectId, state: loading });

    async function load(id: number) {
      // Returning to a project must see any write already issued for it.
      await pendingWrites.current.get(id)?.catch(() => undefined);
      if (selected.current !== selection) return;
      try {
        const memories = await getProjectMemories(id);
        if (selected.current === selection) {
          setSnapshot({ projectId: id, state: { status: "ready", memories, isSaving: false } });
        }
      } catch (error) {
        if (selected.current !== selection) return;
        const accessUnavailable = await hasLostRead(error, id);
        if (selected.current === selection) {
          setSnapshot({ projectId: id, state: { status: accessUnavailable ? "accessUnavailable" : "error" } });
        }
      }
    }

    void load(projectId);
    return () => { selected.current = null; };
  }, [projectId, attempt]);

  async function mutate<T>(
    write: (id: number) => Promise<T>,
    apply: (rows: ProjectMemory[], result: T) => ProjectMemory[],
  ) {
    const selection = selected.current;
    if (!selection || selection.projectId !== projectId || state.status !== "ready") return;
    const id = selection.projectId;
    if (pendingWrites.current.has(id)) return;

    setSnapshot({ projectId: id, state: { ...state, isSaving: true } });
    const operation = write(id);
    pendingWrites.current.set(id, operation);
    try {
      const result = await operation;
      if (selected.current === selection) {
        setSnapshot({
          projectId: id,
          state: { status: "ready", memories: apply(state.memories, result), isSaving: false },
        });
      }
    } catch (error) {
      if (selected.current !== selection) return;
      const accessUnavailable = await hasLostRead(error, id);
      if (selected.current !== selection) return;
      setSnapshot({
        projectId: id,
        state: accessUnavailable ? { status: "accessUnavailable" } : { ...state, isSaving: false },
      });
      if (!accessUnavailable) throw error;
    } finally {
      pendingWrites.current.delete(id);
    }
  }

  return {
    state,
    retry: () => setAttempt(current => current + 1),
    create: (input: ProjectMemoryInput) => mutate(
      id => createProjectMemory(id, input),
      (rows, memory) => [...rows, memory],
    ),
    update: (memoryId: number, input: Partial<ProjectMemoryInput>) => mutate(
      id => updateProjectMemory(id, memoryId, input),
      (rows, memory) => rows.map(row => row.id === memory.id ? memory : row),
    ),
    remove: (memoryId: number) => mutate(
      id => deleteProjectMemory(id, memoryId),
      rows => rows.filter(row => row.id !== memoryId),
    ),
  };
}
