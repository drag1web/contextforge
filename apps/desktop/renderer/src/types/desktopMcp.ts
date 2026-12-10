import type { ContextComposerPreview, TaskPackDraft } from "./index";

export type DesktopMcpConnectionState =
  "disabled" | "ready" | "awaitingApproval" | "connecting" | "connected" | "disconnected" | "error";

export interface DesktopMcpStatus {
  available: boolean;
  enabled: boolean;
  pending: boolean;
  connected: boolean;
  allowCreate: boolean;
  createRequest: "awaitingApproval" | "running" | null;
  state: DesktopMcpConnectionState;
  issue: "declined" | "approvalExpired" | "handshakeFailed" | null;
  testing: boolean;
  lastTest: { ok: true; tools: number; resources: number; prompts: number } | { ok: false } | null;
  configuration: { ready: boolean; command: string; config: string };
}

export interface DesktopMcpContextReview {
  preview: ContextComposerPreview;
  draft: TaskPackDraft;
}

export interface DesktopMcpBridge {
  status(): Promise<DesktopMcpStatus>;
  selfTest(): Promise<void>;
  setEnabled(enabled: boolean): Promise<DesktopMcpStatus>;
  disconnect(): Promise<DesktopMcpStatus>;
  reviewClient(language: "ru" | "en"): Promise<DesktopMcpStatus>;
  setCreateAllowed(enabled: boolean): Promise<DesktopMcpStatus>;
  reviewCreate(language: "ru" | "en"): Promise<
    ({ kind: "review" } & DesktopMcpContextReview) | { kind: "saved" | "declined" | "unavailable" }
  >;
  copyConfiguration(kind: "command" | "config"): Promise<boolean>;
}
