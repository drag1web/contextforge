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
