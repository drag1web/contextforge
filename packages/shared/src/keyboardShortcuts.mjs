export const keyboardShortcuts = [
  {
    id: "navigationBack",
    label: "Back",
    description: "Go to the previous workspace page.",
    displayKeys: "Alt ←",
    key: "arrowleft",
    code: "ArrowLeft",
    alt: true,
    enabled: true,
    preventDefault: true
  },
  {
    id: "navigationForward",
    label: "Forward",
    description: "Go to the next workspace page.",
    displayKeys: "Alt →",
    key: "arrowright",
    code: "ArrowRight",
    alt: true,
    enabled: true,
    preventDefault: true
  },
  {
    id: "toggleFocusMode",
    label: "Focus Mode",
    description: "Toggle focused Task Pack and Context Composer workspace.",
    displayKeys: "Ctrl Shift F",
    key: "f",
    code: "KeyF",
    ctrl: true,
    shift: true,
    enabled: true,
    preventDefault: true
  },
  {
    id: "globalSearch",
    label: "Global Search",
    description: "Search pages, projects, and Task Packs.",
    displayKeys: "Ctrl F",
    key: "f",
    code: "KeyF",
    ctrl: true,
    enabled: true,
    preventDefault: true,
    allowInEditable: true
  },
  {
    id: "navigationAssistant",
    label: "Command Palette",
    description: "Open commands, projects, navigation, and workspace actions.",
    displayKeys: "Ctrl K",
    key: "k",
    code: "KeyK",
    ctrl: true,
    enabled: true,
    preventDefault: true,
    allowInEditable: true
  },
  {
    id: "addProject",
    label: "Add Project",
    description: "Open project folder picker.",
    displayKeys: "Ctrl Shift O",
    key: "o",
    code: "KeyO",
    ctrl: true,
    shift: true,
    enabled: true,
    preventDefault: true
  },
  {
    id: "createTaskPack",
    label: "Create Task Pack",
    description: "Start Task Pack generation flow.",
    displayKeys: "Ctrl Shift T",
    key: "t",
    code: "KeyT",
    ctrl: true,
    shift: true,
    enabled: false,
    placeholder: true,
    preventDefault: true
  },
  {
    id: "openTaskPacks",
    label: "Open Task Packs",
    description: "Jump to Task Packs archive.",
    displayKeys: "Ctrl Shift P",
    key: "p",
    code: "KeyP",
    ctrl: true,
    shift: true,
    enabled: true,
    preventDefault: true
  },
  {
    id: "openSettings",
    label: "Open Settings",
    description: "Jump to application settings.",
    displayKeys: "Ctrl ,",
    key: ",",
    code: "Comma",
    ctrl: true,
    enabled: true,
    preventDefault: true
  },
  {
    id: "zoomIn",
    label: "Zoom In",
    description: "Increase the workspace page zoom.",
    displayKeys: "Ctrl +",
    key: "=",
    code: "Equal",
    ctrl: true,
    shiftOptional: true,
    enabled: true,
    preventDefault: true,
    allowInEditable: true
  },
  {
    id: "zoomOut",
    label: "Zoom Out",
    description: "Decrease the workspace page zoom.",
    displayKeys: "Ctrl -",
    key: "-",
    code: "Minus",
    ctrl: true,
    enabled: true,
    preventDefault: true,
    allowInEditable: true
  },
  {
    id: "zoomReset",
    label: "Reset Zoom",
    description: "Reset the workspace page zoom to 100%.",
    displayKeys: "Ctrl 0",
    key: "0",
    code: "Digit0",
    ctrl: true,
    enabled: true,
    preventDefault: true,
    allowInEditable: true
  }
];

const physicalKeys = {
  Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'",
  BracketLeft: "[", BracketRight: "]", Backslash: "\\", Backquote: "`",
  Minus: "-", Equal: "=", Space: "Space", Enter: "Enter", Tab: "Tab",
  Backspace: "Backspace", Delete: "Delete", Insert: "Insert", Home: "Home", End: "End",
  PageUp: "PageUp", PageDown: "PageDown", ArrowUp: "↑", ArrowDown: "↓",
  ArrowLeft: "←", ArrowRight: "→",
  CapsLock: "CapsLock", NumLock: "NumLock", ScrollLock: "ScrollLock", Pause: "Pause",
  PrintScreen: "PrintScreen", ContextMenu: "ContextMenu",
  IntlBackslash: "Intl\\", IntlRo: "IntlRo", IntlYen: "IntlYen",
};
const keypadKeys = {
  Add: "+", Subtract: "-", Multiply: "*", Divide: "/", Decimal: ".", Comma: ",",
  Enter: "Enter", Equal: "=", Clear: "Clear",
};
const numberedKeypad = /^Numpad([0-9])$/u;
const functionKey = /^F(?:[1-9]|1\d|2[0-4])$/u;
const unmodifiedFunctionKey = /^F(?:[1-9]|1[0-2])$/u;

export function shortcutCodeLabel(code) {
  if (/^(?:Key[A-Z]|Digit[0-9])$/u.test(code)) return code.slice(-1);
  if (functionKey.test(code)) return code;
  if (Object.hasOwn(physicalKeys, code)) return physicalKeys[code];
  if (numberedKeypad.test(code)) return "Num" + code.slice(-1);
  const keypadKey = code.startsWith("Numpad") && code.slice(6);
  return keypadKey && Object.hasOwn(keypadKeys, keypadKey) ? "Num" + keypadKeys[keypadKey] : undefined;
}

export function shortcutKeyFallback(code) {
  if (code === "Space") return " ";
  if (code.startsWith("Arrow")) return code.toLowerCase();
  if (numberedKeypad.test(code)) return code.slice(-1);
  if (code.startsWith("Numpad")) return (keypadKeys[code.slice(6)] ?? code).toLowerCase();
  return (shortcutCodeLabel(code) ?? code).toLowerCase();
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isShortcutBinding(binding) {
  if (!isRecord(binding) || Object.keys(binding).length !== 4 ||
      !["code", "ctrl", "alt", "shift"].every(key => Object.hasOwn(binding, key))) return false;
  const { code, ctrl, alt, shift } = binding;
  return typeof code === "string" && code.length <= 20 && Boolean(shortcutCodeLabel(code)) &&
    typeof ctrl === "boolean" && typeof alt === "boolean" && typeof shift === "boolean" &&
    (ctrl || alt || shift || unmodifiedFunctionKey.test(code)) && !(alt && code === "F4");
}

const enabledShortcuts = keyboardShortcuts.filter(shortcut => shortcut.enabled);
const enabledIds = new Set(enabledShortcuts.map(shortcut => shortcut.id));

export function findShortcutConflict(overrides) {
  const used = new Map();
  for (const defaultBinding of enabledShortcuts) {
    const binding = overrides[defaultBinding.id] ?? defaultBinding;
    const shifts = binding === defaultBinding && defaultBinding.shiftOptional
      ? [false, true] : [Boolean(binding.shift)];
    for (const shift of shifts) {
      const signature = [binding.code, Boolean(binding.ctrl), Boolean(binding.alt), shift].join("|");
      if (used.has(signature)) return [used.get(signature), defaultBinding.id];
      used.set(signature, defaultBinding.id);
    }
  }
  return null;
}

export function isShortcutOverrides(overrides) {
  if (!isRecord(overrides)) return false;
  const entries = Object.entries(overrides);
  return entries.length <= enabledIds.size &&
    entries.every(([id, binding]) => enabledIds.has(id) && isShortcutBinding(binding)) &&
    findShortcutConflict(overrides) === null;
}
