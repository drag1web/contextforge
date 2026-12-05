import type { KeyboardShortcut } from "../../../../../packages/shared/src/keyboardShortcuts.mjs";

export type { KeyboardShortcut, ShortcutActionId } from "../../../../../packages/shared/src/keyboardShortcuts.mjs";

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  const tagName = target.tagName.toLowerCase();

  return (
    target.isContentEditable ||
    tagName === "input" ||
    tagName === "textarea" ||
    tagName === "select"
  );
}

export function matchesKeyboardShortcut(
  event: KeyboardEvent,
  shortcut: KeyboardShortcut
) {
  if (!shortcut.enabled) {
    return false;
  }

  if (!shortcut.allowInEditable && isEditableTarget(event.target)) {
    return false;
  }

  const keyMatches = event.code && event.code !== "Unidentified" && shortcut.code
    ? event.code === shortcut.code
    : event.key.toLowerCase() === shortcut.key.toLowerCase();

  const ctrlMatches = shortcut.ctrl
    ? event.ctrlKey || event.metaKey
    : !event.ctrlKey && !event.metaKey;

  const shiftMatches = shortcut.shiftOptional
    ? true
    : Boolean(shortcut.shift) === event.shiftKey;
  const altMatches = Boolean(shortcut.alt) === event.altKey;

  return keyMatches && ctrlMatches && shiftMatches && altMatches;
}
