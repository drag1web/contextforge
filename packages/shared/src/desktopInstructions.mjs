export const desktopAdditionalRuleLimit = 20;

export function instructionKey(text) {
  return text.replace(/\r\n?/gu, "\n").trim();
}

function literalTemplateInstructions(template) {
  const keys = new Set();
  const bullet = /^[ ]{0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+(\S.*)$/u;
  const fenceStart = /^[ ]{0,3}(`{3,}|~{3,}).*$/u;
  const fenceEnd = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/u;
  let block = [];
  let fence;
  let comment = false;

  function flush() {
    // Match whole literal prose paragraphs and simple, single-line lists.
    // Ambiguous Markdown and interpolated values do not prove equality.
    if (block.length && block.every(line =>
      /^[ ]{0,3}\S/u.test(line) && !/^[ ]{0,3}[#>|<]/u.test(line) &&
      !/\{\{|\}\}|^[ ]{0,3}(?:-{2,}|={2,})[ \t]*$/u.test(line))) {
      const items = block.map(line => bullet.exec(line)?.[1]);
      if (items.every(item => item !== undefined)) {
        items.forEach(item => keys.add(instructionKey(item)));
      } else if (items.every(item => item === undefined)) {
        keys.add(instructionKey(block.join("\n")));
      }
    }
    block = [];
  }

  for (const line of template.replace(/\r\n?/gu, "\n").split("\n")) {
    if (fence) {
      const end = fenceEnd.exec(line)?.[1];
      if (end?.[0] === fence[0] && end.length >= fence.length) fence = undefined;
      continue;
    }
    if (comment || line.includes("<!--")) {
      flush();
      comment = !line.includes("-->");
      continue;
    }
    const opening = fenceStart.exec(line)?.[1];
    if (opening || !line.trim() || /^[ ]{0,3}#{1,6}(?:[ \t]|$)/u.test(line)) {
      flush();
      fence = opening;
      continue;
    }
    block.push(line);
  }
  flush();
  return keys;
}

export function planDesktopInstructions(template, catalogRules, profileRules, manualRules) {
  const seen = literalTemplateInstructions(template);
  function include(text) {
    const key = instructionKey(text);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }

  const displayedRuleIds = new Set(catalogRules.filter(rule => include(rule.content)).map(rule => rule.id));
  const additionalRules = [...profileRules, ...manualRules].filter(include);
  return { displayedRuleIds, additionalRules, seen };
}
