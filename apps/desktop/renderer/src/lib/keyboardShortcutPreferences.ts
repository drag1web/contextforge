import {
  findShortcutConflict,
  isShortcutBinding,
  isShortcutOverrides,
  keyboardShortcuts,
  shortcutCodeLabel,
  shortcutKeyFallback,
  type KeyboardShortcut,
  type ShortcutActionId,
  type ShortcutBinding,
  type ShortcutOverrides,
} from "../../../../../packages/shared/src/keyboardShortcuts.mjs";
import { updateDesktopPreferences } from "../api/client";

export type ShortcutBindingResult =
  | { ok: true }
  | { ok: false; reason: "conflict"; conflictId: ShortcutActionId }
  | { ok: false; reason: "invalid" | "writeFailed" };

const CHANGE_EVENT = "contextforge:keyboard-shortcuts-changed";
let confirmedOverrides: ShortcutOverrides = {};
let captureActive = false;
let saving = false;

function emitChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function restoreKeyboardShortcutOverrides(overrides: ShortcutOverrides | undefined) {
  confirmedOverrides = isShortcutOverrides(overrides) ? overrides : {};
  emitChanged();
}

function modifierParts(binding: Pick<ShortcutBinding, "ctrl" | "alt" | "shift">) {
  return [
    ...(binding.ctrl ? ["Ctrl"] : []),
    ...(binding.alt ? ["Alt"] : []),
    ...(binding.shift ? ["Shift"] : []),
  ];
}

export function getEffectiveKeyboardShortcuts(): KeyboardShortcut[] {
  return keyboardShortcuts.map((shortcut) => {
    const override = confirmedOverrides[shortcut.id];
    if (!override) return shortcut;
    return {
      ...shortcut,
      ...override,
      key: shortcutKeyFallback(override.code),
      displayKeys: [...modifierParts(override), shortcutCodeLabel(override.code)].join(" "),
      shiftOptional: false,
    };
  });
}

export function getEffectiveKeyboardShortcut(id: ShortcutActionId) {
  return getEffectiveKeyboardShortcuts().find((shortcut) => shortcut.id === id);
}

export function isKeyboardShortcutOverridden(id: ShortcutActionId) {
  return Boolean(confirmedOverrides[id]);
}

export function setKeyboardShortcutCaptureActive(active: boolean) {
  captureActive = active;
}

export function isKeyboardShortcutCaptureActive() {
  return captureActive;
}

export function isKeyboardShortcutSaving() {
  return saving;
}

export function keyboardEventToDisplayParts(event: KeyboardEvent): string[] {
  const parts = modifierParts({ ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey });
  const primaryKey = shortcutCodeLabel(event.code);
  if (primaryKey) parts.push(primaryKey);
  return parts;
}

export function splitKeyboardShortcutDisplay(displayKeys: string): string[] {
  return displayKeys.split(/\s+/u).filter(Boolean);
}

export function keyboardEventToBinding(event: KeyboardEvent): ShortcutBinding | null {
  const binding: ShortcutBinding = { code: event.code, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey };
  return !event.metaKey && isShortcutBinding(binding) ? binding : null;
}

async function saveOverrides(next: ShortcutOverrides, actionId?: ShortcutActionId): Promise<ShortcutBindingResult> {
  const conflict = findShortcutConflict(next);
  if (conflict) return { ok: false, reason: "conflict", conflictId: conflict[0] === actionId ? conflict[1] : conflict[0] };
  if (saving) return { ok: false, reason: "writeFailed" };

  saving = true;
  emitChanged();
  try {
    const settings = await updateDesktopPreferences({ shortcutOverrides: next });
    if (!isShortcutOverrides(settings.shortcutOverrides)) return { ok: false, reason: "writeFailed" };
    confirmedOverrides = settings.shortcutOverrides;
    return { ok: true };
  } catch {
    return { ok: false, reason: "writeFailed" };
  } finally {
    saving = false;
    emitChanged();
  }
}

export function setKeyboardShortcutBinding(id: ShortcutActionId, binding: ShortcutBinding): Promise<ShortcutBindingResult> {
  if (!isShortcutBinding(binding) || !keyboardShortcuts.some((shortcut) => shortcut.id === id && shortcut.enabled)) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  return saveOverrides({ ...confirmedOverrides, [id]: binding }, id);
}

export function resetKeyboardShortcutBinding(id: ShortcutActionId): Promise<ShortcutBindingResult> {
  const next = { ...confirmedOverrides };
  delete next[id];
  return saveOverrides(next, id);
}

export function resetAllKeyboardShortcutBindings(): Promise<ShortcutBindingResult> {
  return saveOverrides({});
}

export function subscribeKeyboardShortcutChanges(handler: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(CHANGE_EVENT, handler);
  return () => window.removeEventListener(CHANGE_EVENT, handler);
}
