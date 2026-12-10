/// <reference types="vite/client" />

import type {
  DesktopSyncPairInput,
  DesktopSyncLaunchRequest,
  DesktopSyncStatus,
  DesktopSyncTaskPackDelivery,
  DesktopSyncTaskPackInboxItem,
  DesktopSyncTaskPackUpload,
  DesktopSyncCloudTaskPack
} from "./types/desktopSync";

import type { Project } from "./types";
import type { LocalTaskPackBridge } from "./types/localTaskPacks";
import type { ProjectRestoreResult } from "./types/projectRegistrations";
import type { ReportsExportReply, ReportsExportRequest } from "./utils/reportsExport";
import type { GitHubAuthBridge } from "./types/githubAuth";
import type { DiscordPresenceBridge } from "./lib/discordPresence";
import type { WindowsIntegrationsBridge } from "./lib/desktopNotifications";
import type { DesktopMcpBridge } from "./types/desktopMcp";
import type { GitHubRepositoryCommand, GitHubRepositoryReply } from "../../../../packages/shared/src/desktopGithubRepository.js";
import type { DesktopGitHubIssuesCommand, DesktopGitHubIssuesReply } from "../../../../packages/shared/src/desktopGitHubIssues.js";

declare global {
  interface OwnedDesktopStatus {
    state: "stopped" | "starting" | "ready" | "disconnected" | "failed" | "stopping";
    generation: number;
    profileMode?: "temporary" | "synthetic" | "local";
    storageError?: string;
  }

  interface Window {
    contextforge?: {
      selectProjectFolder: (language: "ru" | "en") => Promise<Project | null>;
      restoreProjectFolder: (reference: string, language: "ru" | "en") => Promise<ProjectRestoreResult>;
      onProjectScanStarted: (listener: () => void) => () => void;
      revokeProjectTrust: (reference: string, language: "ru" | "en") => Promise<boolean>;
      agentsDocument?: {
        save: (projectId: number, markdown: string, language: "en" | "ru") => Promise<boolean>;
        copy: (markdown: string) => Promise<boolean>;
        export: (markdown: string, language: "ru" | "en") => Promise<boolean>;
      };
      localTaskPacks?: LocalTaskPackBridge;
      saveReportsExport?: (request: ReportsExportRequest, language: "en" | "ru") => Promise<ReportsExportReply>;
      githubAuth?: GitHubAuthBridge;
      githubRepository?: {
        request(command: GitHubRepositoryCommand): Promise<GitHubRepositoryReply>;
        onProjectAccessChanged(handler: () => void): () => void;
      };
      githubIssues?: { request(command: DesktopGitHubIssuesCommand): Promise<DesktopGitHubIssuesReply> };
      discordPresence?: DiscordPresenceBridge;
      windowsIntegrations?: WindowsIntegrationsBridge;
      desktopMcp?: DesktopMcpBridge;
      readonlyBackend?: {
        request: (input: { method: string; path: string; body?: unknown }) => Promise<{ status: number; data: unknown }>;
        status: () => Promise<OwnedDesktopStatus>;
        restart: () => Promise<OwnedDesktopStatus>;
        revoke: () => Promise<true>;
        onState: (listener: (status: OwnedDesktopStatus) => void) => () => void;
      };
      openExternalUrl?: (url: string) => Promise<boolean>;
      workspaceZoom?: {
        getFactor: () => number;
        setFactor: (factor: number) => number;
      };
      desktopSync?: {
        getStatus: (options?: {
          refresh?: boolean;
        }) => Promise<DesktopSyncStatus>;
        pair: (input: DesktopSyncPairInput) => Promise<DesktopSyncStatus>;
        peekLaunchRequest: () => Promise<DesktopSyncLaunchRequest | null>;
        consumeLaunchRequest: () => Promise<DesktopSyncLaunchRequest | null>;
        onLaunchRequest: (listener: (request: DesktopSyncLaunchRequest) => void) => () => void;
        heartbeat: () => Promise<DesktopSyncStatus>;
        checkForUpdates: () => Promise<DesktopSyncStatus>;
        publishTaskPack: (taskPack: DesktopSyncTaskPackUpload) => Promise<DesktopSyncCloudTaskPack>;
        getTaskPackInbox: () => Promise<DesktopSyncTaskPackInboxItem[]>;
        acknowledgeTaskPack: (
          deliveryId: string,
          status: "imported" | "dismissed" | "failed",
          options?: { error?: string; contentHash?: string }
        ) => Promise<DesktopSyncTaskPackDelivery>;
        unpair: () => Promise<DesktopSyncStatus>;
        openPairingPage: (siteUrl: string) => Promise<boolean>;
        onStatusChanged: (
          listener: (status: DesktopSyncStatus) => void
        ) => () => void;
      };
      windowControls?: {
        minimize: () => void;
        toggleMaximize: () => void;
        close: () => void;
        isMaximized: () => Promise<boolean>;
        startupLayoutReady: () => Promise<boolean>;
      };
    };
  }
}

export {};
