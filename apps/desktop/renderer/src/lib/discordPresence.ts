export type DiscordPresenceActivity =
  | "dashboard"
  | "projects"
  | "project_details"
  | "scanners"
  | "context_builder"
  | "task_pack_archive"
  | "task_pack_builder"
  | "analyzing_task_context"
  | "generating_task_pack"
  | "running_validation"
  | "context_review"
  | "task_pack_result"
  | "agents"
  | "templates"
  | "integrations"
  | "github"
  | "reports"
  | "validation_lab"
  | "account_sync"
  | "settings";

export type DiscordPresenceStatus = {
  enabled: boolean;
  state: "disabled" | "connecting" | "waiting" | "connected" | "retrying";
  storageError: boolean;
  revision: number;
};

export type DiscordPresenceBridge = {
  getStatus: () => Promise<DiscordPresenceStatus>;
  setEnabled: (enabled: boolean, language: "ru" | "en") => Promise<DiscordPresenceStatus>;
  setActivity: (activity: DiscordPresenceActivity) => Promise<boolean>;
  onStatus: (listener: (status: DiscordPresenceStatus) => void) => () => void;
};

const PAGE_ACTIVITY: Record<string, DiscordPresenceActivity> = {
  dashboard: "dashboard",
  projects: "projects",
  scanners: "scanners",
  context: "context_builder",
  taskPacks: "task_pack_archive",
  agents: "agents",
  templates: "templates",
  integrations: "integrations",
  github: "github",
  reports: "reports",
  accountSync: "account_sync",
  settings: "settings",
};

export function resolveDiscordPresenceActivity(input: {
  activePage: string;
  hasGeneratedTaskPack: boolean;
  hasContextComposerPreview: boolean;
  hasTaskPackDraft: boolean;
  hasSelectedProjectDetails: boolean;
  reportsActivity: "reports" | "validation_lab";
}): DiscordPresenceActivity {
  if (input.hasGeneratedTaskPack) {
    return "task_pack_result";
  }

  if (input.hasContextComposerPreview) {
    return "context_review";
  }

  if (input.hasTaskPackDraft) {
    return "task_pack_builder";
  }

  if (input.hasSelectedProjectDetails) {
    return "project_details";
  }

  if (input.activePage === "reports") {
    return input.reportsActivity;
  }

  return PAGE_ACTIVITY[input.activePage] ?? "dashboard";
}

export async function setDiscordPresenceActivity(
  activity: DiscordPresenceActivity,
): Promise<void> {
  try {
    await window.contextforge?.discordPresence?.setActivity(activity);
  } catch {
    // Discord Presence is optional and must never affect renderer behavior.
  }
}
