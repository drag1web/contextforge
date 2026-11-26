import { isSecretLikeSemanticLiteral } from "../domain/semanticLiteralSafety.js";

// Small instruction/function-word lists, not a domain vocabulary or translator.
// Retain the previous English exclusions; add common English/Russian request
// scaffolding so alphabetic order and generic imperatives do not choose queries.
const LOW_INFORMATION_WORDS = new Set([
  "add", "change", "create", "find", "locate", "discover", "implementation", "implement", "owner",
  "repository", "requested", "task", "the", "this", "where", "which",
  "please", "need", "needs", "should", "would", "could", "must", "determine",
  "update", "fix", "show", "make", "with", "into", "and", "for", "from",
  "that", "then", "when", "will",
  "why", "how", "what", "who", "whom", "whose", "whether",
  "can", "may", "might", "shall", "do", "does", "did",
  "is", "are", "was", "were", "be", "been", "being", "have", "has", "had",
  "you", "your", "yours", "we", "our", "ours", "they", "their", "them",
  "it", "its", "there", "these", "those", "than", "also", "even", "about",
  "explain", "describe", "trace", "understand",
  "нужно", "нужен", "нужна", "необходимо", "следует", "требуется", "пожалуйста",
  "добавить", "добавь", "изменить", "измени", "создать", "создай", "найти",
  "найди", "определить", "определи", "покажи", "обновить", "обнови",
  "исправить", "исправь", "реализовать", "реализуй", "это", "этот", "эта",
  "эти", "как", "какой", "какая", "какие", "который", "которая", "которые",
  "чтобы", "для", "при", "или", "также", "где", "что", "его", "она", "они", "оно",
  "почему", "зачем", "откуда", "куда", "кто", "быть", "был", "была", "были", "есть",
  "может", "могут", "можно", "вас", "ваш", "ваши", "наш", "наши",
]);

/** Exact source-language terms in first-occurrence order, at most three.
 * No stemming, translation, owner hints, repository lookups or semantic claims.
 * No content term means no fallback query; the investigation must remain honest.
 */
export function selectDeterministicTaskTerms(task: string | undefined): string[] {
  // Check the complete literal before splitting: otherwise tokenization could
  // detach a credential value from its sensitive assignment/Bearer prefix.
  if (!task || isSecretLikeSemanticLiteral(task)) return [];
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const match of task.matchAll(/[\p{L}_$][\p{L}\p{M}\p{N}_.$-]{2,}/gu)) {
    const value = match[0].replace(/[.-]+$/u, "");
    const key = value.toLowerCase();
    if (
      [...value].length < 3 || LOW_INFORMATION_WORDS.has(key) ||
      seen.has(key) || isSecretLikeSemanticLiteral(value)
    ) continue;
    seen.add(key);
    terms.push(value);
    if (terms.length === 3) break;
  }
  return terms;
}

export interface DeterministicSearchCue {
  type: "search_text" | "search_symbols";
  query: string;
}

const quotedValue = /"([^"\r\n]+)"|'([^'\r\n]+)'|«([^»\r\n]+)»|“([^”\r\n]+)”|\x60([^\x60\r\n]+)\x60/gu;
const identifier = /^[\p{L}_$][\p{L}\p{N}_$]{2,79}$/u;
const distinctiveIdentifier = /[\p{Ll}\p{N}][\p{Lu}]|[_$]/u;
const replacementSource = [
  /^\s*(?:please\s+)?(?:change|update|replace|rename|set)\b[^\r\n]*?\bfrom\s+(?<old>[^\r\n]{2,100}?)\s+to\s+/iu,
  /^\s*(?:please\s+)?(?:change|update|set)\s+(?:the\s+)?(?<old>[^\r\n]{2,100}?)\s+(?:button|link|tab|menu item|label|heading|field)(?:\s+(?:text|label|caption|title))?\s+to\s+/iu,
  /^\s*(?:please\s+)?(?:replace|rename)\s+(?<old>[^\r\n]{2,100}?)\s+(?:with|to)\s+/iu,
  /(?:текст|надпись|название|подпись|заголовок)\s+(?:кнопки|ссылки|вкладки|пункта меню|поля|раздела)\s+(?<old>[^\r\n]{2,100}?)\s+на\s+/iu,
  /(?:замени(?:ть)?|переименуй|переименовать)\s+(?<old>[^\r\n]{2,100}?)\s+на\s+/iu,
];

function searchTask(task: string) {
  for (const pattern of replacementSource) {
    const match = pattern.exec(task);
    const old = match?.groups?.old;
    if (match && old) {
      return { text: task.slice(0, match.index) + match[0].slice(0, match[0].lastIndexOf(old) + old.length), old };
    }
  }
  return { text: task, old: undefined };
}

function cleanValue(value: string): string {
  return value.trim().replace(/^["'«“\x60]|["'»”\x60]$/gu, "").trim();
}

/** Specific values are leads. Search, parsing, and ownership still require
 * their own request-bound evidence. A replacement destination is not a lead. */
export function selectExactTaskSearchCues(task: string | undefined): DeterministicSearchCue[] {
  if (!task || isSecretLikeSemanticLiteral(task)) return [];
  const { text, old } = searchTask(task);
  const context = old ? old : text;
  const namesSymbols = /\b(?:symbol|identifier|declaration|type|function|component|usages?|references?)\b|(?:символ|идентификатор|объявлен|использован|функци|компонент|\bтип\b)/iu.test(text);
  const cues: DeterministicSearchCue[] = [];
  function add(value: string, asIdentifier = false) {
    const query = cleanValue(value);
    if (query.length < 3 || query.length > 100 || isSecretLikeSemanticLiteral(query)) return;
    if (LOW_INFORMATION_WORDS.has(query.toLowerCase()) || cues.some(cue => cue.query === query)) return;
    cues.push({ type: identifier.test(query) && (asIdentifier || distinctiveIdentifier.test(query)) ? "search_symbols" : "search_text", query });
  }
  if (old) add(old);
  for (const quote of context.matchAll(quotedValue)) {
    const value = quote.slice(1).find(part => part !== undefined);
    if (value) add(value, quote[5] !== undefined);
  }
  if (namesSymbols) {
    for (const match of context.matchAll(/[\p{L}_$][\p{L}\p{N}_$]{2,79}/gu)) {
      const token = match[0];
      if (distinctiveIdentifier.test(token)) add(token, true);
    }
  }
  return cues.slice(0, 3);
}

export function selectDeterministicSearchCues(task: string | undefined): DeterministicSearchCue[] {
  if (!task || isSecretLikeSemanticLiteral(task)) return [];
  const specific = selectExactTaskSearchCues(task);
  const fallback = selectDeterministicTaskTerms(searchTask(task).text);
  return [...specific, ...fallback.filter(query => !specific.some(cue => cue.query === query))
    .map(query => ({ type: "search_text" as const, query }))].slice(0, 3);
}
