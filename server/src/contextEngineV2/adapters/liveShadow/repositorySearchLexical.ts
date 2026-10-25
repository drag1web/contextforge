import { isSecretLikeSemanticLiteral } from "../../domain/semanticLiteralSafety.js";
import type { ProjectInventorySemanticFacts } from "../../../scanner/projectInventoryScanner.js";

// Query-local limits, not scanner/Runner budget changes. Oversized individual
// strings are omitted, never prefix-truncated before checking for credentials.
const MAX_VALUE_CHARS = 2048;
const MAX_VALUES = 512;
const MAX_TOTAL_CHARS = 65536;
const MAX_FIELD_ENTRIES = 32;
const STRING_FIELDS = [
  "declarations", "references", "assignments", "objectProperties", "typeFields",
  "stateSymbols", "translationKeys", "routePaths", "stringLiterals",
] as const satisfies readonly (keyof ProjectInventorySemanticFacts)[];

// Inspect only own data properties of the explicitly selected schema. Never
// invoke accessors, stringify objects, traverse symbolSyntax or follow cycles.
function data(object: unknown, key: PropertyKey): unknown {
  if (!object || typeof object !== "object") return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    return descriptor && "value" in descriptor ? descriptor.value : undefined;
  } catch { return undefined; }
}

function arrayLength(value: unknown, limit: number): number {
  try {
    if (!Array.isArray(value)) return 0;
    const length = data(value, "length");
    return typeof length === "number" && Number.isSafeInteger(length) && length >= 0 ? Math.min(length, limit) : 0;
  } catch { return 0; }
}

export function safeSearchLiteral(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_VALUE_CHARS &&
    !isSecretLikeSemanticLiteral(value);
}

/** Bounded projection of real inventory metadata, not additional index facts. */
export function repositorySearchValues(file: unknown, mode: "paths" | "text" | "symbols"): string[] {
  const values: string[] = [];
  let chars = 0;
  function add(value: unknown): void {
    if (!safeSearchLiteral(value) || values.length >= MAX_VALUES || chars + value.length > MAX_TOTAL_CHARS) return;
    chars += value.length;
    values.push(value);
  }
  function strings(value: unknown, limit = MAX_FIELD_ENTRIES): void {
    for (let i = 0, count = arrayLength(value, limit); i < count; i += 1) add(data(value, String(i)));
  }
  function pair(value: unknown): void {
    const key = data(value, "key");
    const text = data(value, "value");
    if (!safeSearchLiteral(key) || !safeSearchLiteral(text)) return;
    // A pair must be screened together: splitting password/value can lose the
    // context needed by the shared production secret-literal guard.
    if (/^(?:api[_-]?key|token|access[_-]?token|auth[_-]?token|authorization|password|passwd|secret|client[_-]?secret|registry[_-]?token)$/iu.test(key) ||
      isSecretLikeSemanticLiteral(`${key}=${text}`)) return;
    add(key);
    add(text);
  }
  add(data(file, "path"));
  if (mode === "paths") { add(data(file, "name")); return values; }
  if (mode === "symbols") {
    // Covers the scanner's existing 40-symbol/32-export/128-import limits.
    for (const key of ["symbols", "exports", "imports"]) strings(data(file, key), 128);
    return values;
  }
  strings(data(file, "textHints"));
  const facts = data(file, "semanticFacts");
  for (const key of STRING_FIELDS) strings(data(facts, key));
  const translations = data(facts, "translationEntries");
  for (let i = 0, count = arrayLength(translations, MAX_FIELD_ENTRIES); i < count; i += 1) {
    pair(data(translations, String(i)));
  }
  const structured = data(facts, "structuredEntries");
  for (let i = 0, count = arrayLength(structured, 16); i < count; i += 1) {
    const entries = data(data(structured, String(i)), "values");
    for (let j = 0, pairs = arrayLength(entries, 8); j < pairs; j += 1) pair(data(entries, String(j)));
  }
  return values;
}

const LOW_INFORMATION = new Set([
  "please", "should", "would", "could", "change", "update", "create", "remove",
  "implement", "implementation", "repository", "нужно", "необходимо", "требуется",
  "пожалуйста", "добавить", "изменить", "определить", "определи", "исправить", "реализовать",
]);
// Inflection endings only, not a translator, synonym table or full stemmer.
const CYRILLIC_ENDINGS = ["ами", "ями", "ой", "ей", "ам", "ям", "ах", "ях", "ом", "ем", "ов", "ев", "а", "я", "ы", "и", "у", "ю", "е", "о"];

function script(value: string): "latin" | "cyrillic" | undefined {
  if (/^(?:\p{Script=Latin}\p{M}*)+$/u.test(value)) return "latin";
  if (/^(?:\p{Script=Cyrillic}\p{M}*)+$/u.test(value)) return "cyrillic";
  return undefined;
}

/** No edit distance/substrings: whole same-script words sharing a long stem.
 * Latin supports only s/es plural endings; Cyrillic only the small ending set.
 * This can still create lexical false positives; it never proves ownership.
 */
function stems(token: string): string[] {
  if (token.length > 32 || (token.match(/\p{L}/gu)?.length ?? 0) < 6 || LOW_INFORMATION.has(token)) return [];
  const language = script(token);
  if (!language) return [];
  const endings = language === "latin" ? ["es", "s"] : CYRILLIC_ENDINGS;
  return [token, ...endings.flatMap((ending) => {
    const root = token.endsWith(ending) ? token.slice(0, -ending.length) : "";
    return (root.match(/\p{L}/gu)?.length ?? 0) >= 5 && !LOW_INFORMATION.has(root) ? [root] : [];
  })];
}

export function lexicalQuery(needle: string): { script: "latin" | "cyrillic"; stems: readonly string[] } | undefined {
  const token = needle.normalize("NFC");
  const language = script(token);
  const roots = stems(token);
  return language && roots.length ? { script: language, stems: roots } : undefined;
}

export function hasLexicalMatch(values: readonly string[], query: NonNullable<ReturnType<typeof lexicalQuery>>): boolean {
  let visited = 0;
  for (const value of values) {
    // Include digits and identifier separators in the boundary: do not turn
    // a fragment of an identifier, number or mixed-script token into a word.
    for (const match of value.toLocaleLowerCase("en-US").normalize("NFC").matchAll(/[\p{L}\p{M}\p{N}_$]+/gu)) {
      visited += 1;
      if (visited > 512) return false;
      const token = match[0];
      if (script(token) !== query.script) continue;
      if (stems(token).some((root) => query.stems.includes(root))) return true;
    }
  }
  return false;
}
