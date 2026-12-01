import type { Project } from "./index";

export interface ProjectRegistration {
  reference: string;
  name: string;
  updatedAt: string;
  activeProjectId: number | null;
  trusted: boolean;
}

export interface ProjectRegistrations {
  total: number;
  projects: ProjectRegistration[];
}

export type ProjectRegistrationState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: ProjectRegistrations };

export type ProjectRestoreResult =
  | { status: "restored"; project: Project }
  | { status: "cancelled" | "wrong-root" | "unavailable" };
