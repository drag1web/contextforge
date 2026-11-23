import type { InvestigationPurpose } from "../contextEngineV2/contracts/index.js";
import type { TaskUnderstanding } from "../ollama/taskUnderstanding.js";
import type { ProjectInventory, ProjectInventoryFile } from "../scanner/projectInventoryScanner.js";
import { extractClassifiedFileMentions } from "../selection/explicitFileMentions.js";

const words = (value: string) => value.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").toLowerCase()
  .match(/[\p{L}\p{N}]{3,}/gu) ?? [];
const ignoredTerms = new Set(["the", "and", "with", "from", "for", "how", "why", "after", "when", "this", "must",
  "current", "existing", "change", "preserve", "trace", "review", "explain", "where", "file", "файл", "чтобы"]);
const normalize = (value: string) => value.replace(/\\/gu, "/").replace(/^\.\//u, "").toLowerCase();
const routeMention = /\b(?:GET|POST|PATCH|PUT|DELETE|HEAD)\s+(\/[\w/:-]{2,200})/u;
const pathTokenBoundary = "[^\\p{L}\\p{N}_./\\\\-]";

function canonicalizeMention(task: string, mention: string, canonicalPath: string) {
  const pattern = mention.replace(/\\/gu, "/").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    .replaceAll("/", "[/\\\\]");
  const token = new RegExp("(^|" + pathTokenBoundary + ")" + pattern + "(?=$|" + pathTokenBoundary + ")", "giu");
  return task.replace(token, (_match, space: string) => space + canonicalPath);
}

export function prioritizeAdmittedSource(task: string) {
  const mentions = extractClassifiedFileMentions(task).map(mention => normalize(mention.path));
  const hasRoute = routeMention.test(task);
  const terms = new Set(words(task).filter(word => !ignoredTerms.has(word)));
  return (file: ProjectInventoryFile) => {
    const candidate = normalize(file.path);
    const exact = mentions.some(mention => candidate === mention || candidate.endsWith("/" + mention));
    const fileTerms = new Set(words(file.name.replace(/\.[^.]+$/u, "")));
    const direct = [...fileTerms].filter(word => terms.has(word)).length;
    const ancestry = new Set(words(file.path.slice(0, -file.name.length)));
    const nearby = [...ancestry].filter(word => terms.has(word)).length;
    const transport = hasRoute && ["api-route", "client-api", "server-entry", "service"].includes(file.role);
    return (exact ? 1000 : 0) + direct * 20 + Math.min(nearby, 6) + (transport ? 19 : 0) -
      (file.kind === "test" ? 12 : 0) - (file.isLikelyGenerated ? 30 : 0);
  };
}

const readOnly = /(?:^|[.!?;]\s+)(?:please\s+)?(?:investigate|trace|explain|review|inspect|analy[sz]e|find\s+(?:why|where|how)|разберись|исследуй|объясни|проверь|проследи|проанализируй)(?=\s|[,:!?]|$)|\b(?:read[- ]only|(?:this is|only)\s+(?:an?\s+)?investigation)\b|только\s+(?:чтение|анализ)/iu;
const vague = /\b(?:better|more correctly|more appropriate|improve it)\b|(?:работало|обрабатывались)\s+(?:лучше|правильнее)(?=\W|$)/iu;
const insufficient = /\b(?:no|without)\b[^.!?]{0,70}\b(?:repro(?:duction|ducible)|stack trace|evidence)\b|(?:нет|без)\s+(?:шагов|воспроизведения|доказательств)/iu;

export function admittedTaskIntent(task: string, understanding: TaskUnderstanding, inventory: ProjectInventory,
  namedTargets: ReadonlyArray<{ kind: string; value: string; name?: string; provenance?: string }> = []) {
  const files = inventory.files.filter(file => file.canReadText && !file.isLikelyGenerated);
  const directLocation = /^\s*(?:please\s+)?(?:in|inside|within|в)\s+["'\x60]?([^,\s"'\x60]+)["'\x60]?\s*,\s*(?:keep|make|change|update|fix|add|remove|сохрани|измени|исправь|добавь)(?=\s)/iu.exec(task);
  const mentions = extractClassifiedFileMentions(task).filter(mention =>
    mention.role !== "artifact-reference" || normalize(mention.path) === normalize(directLocation?.[1] ?? ""));
  const paths = new Set<string>();
  let unresolved = false;
  let normalizedTask = task;
  for (const mention of mentions) {
    const name = normalize(mention.path);
    const exact = files.filter(file => normalize(file.path) === name);
    const matches = exact.length ? exact : files.filter(file => normalize(file.path).endsWith("/" + name));
    if (matches.length !== 1) {
      unresolved = true;
      continue;
    }
    const canonicalPath = matches[0]!.path;
    paths.add(canonicalPath);
    normalizedTask = canonicalizeMention(normalizedTask, mention.path, canonicalPath);
  }
  for (const target of namedTargets) {
    if (target.kind !== "symbol" && target.kind !== "component" && target.kind !== "function") continue;
    if (!["inventory_exact", "user_confirmed"].includes(target.provenance ?? "")) continue;
    const name = target.name ?? target.value;
    const owners = files.filter(file => file.kind !== "test" && file.semanticFacts?.symbolSyntax?.declarations.includes(name));
    if (owners.length === 1) paths.add(owners[0]!.path);
  }
  const isReadOnly = readOnly.test(task) || ["review", "investigate"].includes(understanding.action);
  const ambiguous = !isReadOnly && (unresolved || !understanding.canProceed ||
    (paths.size === 0 && vague.test(task)));
  const purpose: InvestigationPurpose = ambiguous ? "clarification" :
    isReadOnly || insufficient.test(task) || paths.size === 0 ? "review_context" : "implementation_context";
  const route = routeMention.exec(task)?.[1];
  // Route hints are candidates for READ. The lexical scanner does not prove
  // registration method, callable ownership or a connection across transports.
  const routeLeads = route && purpose === "review_context" && paths.size === 0
    ? files.filter(file => file.kind !== "test" && file.semanticFacts?.routePaths.some(candidate =>
        candidate === route || candidate.replace(/^\/[^/]+(?=\/)/u, "") === route))
    : [];
  return { purpose, normalizedTask, paths: [...paths],
    readLeads: routeLeads.length === 1 ? [routeLeads[0]!.path] : [], ambiguous,
    missingReproduction: insufficient.test(task) && !paths.size && !route };
}

export function requireAdmittedClarification(understanding: TaskUnderstanding, ambiguous: boolean): TaskUnderstanding {
  if (!ambiguous || !understanding.canProceed) return understanding;
  const russian = /[а-яё]/iu.test(understanding.goal);
  return {
    ...understanding, canProceed: false, readiness: "needs_clarification",
    clarificationQuestion: russian
      ? "Какой файл или поведение нужно изменить и по какому результату проверить изменение?"
      : "Which file or behavior should change, and what result would confirm the change?",
  };
}
