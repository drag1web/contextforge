import { desktopAdditionalRuleLimit } from "../../../../../packages/shared/src/desktopInstructions.mjs";

const errorKeys = new Map([
  ["task_pack_invalid", "invalid"],
  ["task_pack_project_access_required", "projectAccessRequired"],
  ["task_pack_project_root_unavailable", "projectRootUnavailable"],
  ["task_pack_source_changed", "sourceChanged"],
  ["task_pack_source_unavailable", "readUnavailable"],
  ["task_pack_source_sensitive", "sensitive"],
  ["task_pack_memory_unavailable", "memoryUnavailable"],
  ["task_pack_memory_changed", "memoryChanged"],
  ["task_pack_memory_too_large", "memoryTooLarge"],
  ["task_pack_template_incompatible", "templateIncompatible"],
  ["task_pack_timeout", "timeout"],
  ["task_pack_stale", "stale"],
  ["task_pack_busy", "busy"],
  ["task_pack_save_failed", "saveFailed"],
  ["task_pack_saved_unavailable", "openFailed"],
  ["task_pack_export_destination", "exportDestination"],
  ["task_pack_export_failed", "exportFailed"],
]);

export function localTaskPackErrorKey(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const key = errorKeys.get(error.message);
  if (key) console.warn("Desktop Task Pack operation", error.message);
  return key;
}

export function localTaskPackRuleLimit(error: unknown): { count: number; limit: number } | undefined {
  if (!(error instanceof Error)) return undefined;
  const match = /^task_pack_additional_rules_limit:([1-9]\d{0,4})$/u.exec(error.message);
  const count = match ? Number(match[1]) : 0;
  return count > desktopAdditionalRuleLimit ? { count, limit: desktopAdditionalRuleLimit } : undefined;
}
