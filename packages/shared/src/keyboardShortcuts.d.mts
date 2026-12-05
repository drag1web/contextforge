export type ShortcutActionId =
  | "navigationBack"
  | "navigationForward"
  | "toggleFocusMode"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "globalSearch"
  | "navigationAssistant"
  | "addProject"
  | "createTaskPack"
  | "openSettings"
  | "openTaskPacks";

export interface KeyboardShortcut {
  id: ShortcutActionId;
  label: string;
  description: string;
  displayKeys: string;

  /**
   * event.key fallback.
   * Can depend on keyboard layout.
   */
  key: string;

  /**
   * event.code is layout-independent.
   * Example: KeyF works for Ctrl+F even on Russian layout.
   */
  code?: string;

  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  enabled: boolean;
  placeholder?: boolean;
  preventDefault?: boolean;
  allowInEditable?: boolean;
  shiftOptional?: boolean;
}

export type ShortcutBinding = {
  code: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
};

export type ShortcutOverrides = Partial<Record<ShortcutActionId, ShortcutBinding>>;

export const keyboardShortcuts: readonly KeyboardShortcut[];
export function isShortcutBinding(binding: unknown): binding is ShortcutBinding;
export function isShortcutOverrides(overrides: unknown): overrides is ShortcutOverrides;
export function findShortcutConflict(overrides: ShortcutOverrides): [ShortcutActionId, ShortcutActionId] | null;
export function shortcutCodeLabel(code: string): string | undefined;
export function shortcutKeyFallback(code: string): string;
