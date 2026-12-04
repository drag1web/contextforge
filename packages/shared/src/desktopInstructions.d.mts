export const desktopAdditionalRuleLimit: 20;
export function instructionKey(text: string): string;
export function planDesktopInstructions(
  template: string,
  catalogRules: readonly { id: string; content: string }[],
  profileRules: readonly string[],
  manualRules: readonly string[],
): { displayedRuleIds: Set<string>; additionalRules: string[]; seen: Set<string> };
