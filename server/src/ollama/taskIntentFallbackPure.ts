import { isExplicitFileTargetMention } from "../selection/explicitFileMentions.js";
import { getImplementationScopeConstraints } from "../selection/negativeConstraintSemantics.js";
import { buildFallbackTaskUnderstanding } from "./taskUnderstanding.js";
import type {
    TaskArea, TaskRiskLevel, StructuredIntentTarget, StructuredTaskIntent, TaskIntentAnalysis,
} from "./taskIntentAnalyzer.js";

// This is the same Pick<AnalyzeTaskIntentInput, "rawTask" | "taskType"> used
// by the original private fallback. It has no runtime dependency on the analyzer.
type AnalyzeTaskIntentInput = { rawTask: string; taskType: string };
export interface PureTaskIntentFallbackInput {
    rawTask: string;
    taskType: string;
    projectTree?: string[];
}

// Original production declarations below are moved verbatim (LF line endings).
// Keep keyword tables private; shared model/prompt helpers use the same binding.
type AreaScores = Record<TaskArea, number>;

const STOP_WORDS = new Set([
    "это", "как", "что", "там", "или", "если", "нет", "надо", "нужно", "сделай",
    "переделай", "исправь", "почини", "добавь", "замени", "убери", "чтобы",
    "когда", "где", "для", "при", "под", "над", "без", "его", "её", "она",
    "они", "оно", "мне", "тебе", "тут", "всё", "все", "какое", "какая",
    "какой", "после", "сейчас", "слишком", "много", "нового", "новый", "новая",
    "основные", "текущую", "полностью", "the", "and", "for", "with", "from",
    "this", "that", "make", "change", "fix", "add", "remove", "update", "new",
    "current", "better", "more", "less", "after", "before", "when", "where", "what", "how"
]);

const GENERIC_DOMAIN_WORDS = new Set([
    "api", "app", "application", "asset", "assets", "backend", "build", "button", "buttons",
    "client", "code", "component", "components", "config", "dashboard", "design", "docs",
    "documentation", "endpoint", "file", "files", "form", "frontend", "home", "homepage",
    "icon", "image", "layout", "logic", "main", "menu", "modal", "page", "pages",
    "refactor", "route", "screen", "server", "service", "style", "styles", "test",
    "tests", "ui", "ux", "view", "views", "авторизации", "бэкенд", "бекенд",
    "внешний", "вид", "визуального", "главной", "главный", "дизайн", "иконку",
    "инструкцию", "кнопку", "команды", "компонент", "логика", "пользователя",
    "проект", "проекта", "проверки", "серверный", "страница", "странице", "сценарий",
    "формы", "экран", "экране"
]);

function getDurationMs(startedAt: number) {
    return Date.now() - startedAt;
}

function normalizePath(value: string) {
    return value.replace(/\\/g, "/").trim();
}

function normalizeForCompare(value: string) {
    return normalizePath(value).toLowerCase();
}

function includesAny(value: string, terms: string[]) {
    const normalized = normalizeForCompare(value);
    return terms.some((term) => normalized.includes(term));
}

function matchesAny(value: string, patterns: RegExp[]) {
    const normalized = normalizeForCompare(value);
    return patterns.some((pattern) => pattern.test(normalized));
}

function hasRuntimeNoBackendConstraint(rawTask: string) {
    return matchesAny(rawTask, [
        /\b(?:backend|api|server|auth|authorization|authentication|session|token|cookie|database|db|endpoint|route)\b[^.!?\n]{0,120}\b(?:do\s+not|don't|dont)\s+(?:touch|change|edit|modify|create|add|introduce|register)\b/i,
        /\b(?:no|without)\s+(?:new|separate|additional)\s+(?:backend|api|server|endpoint|route)\b/i,
        /без\s+(?:нов\p{L}*|отдельн\p{L}*|дополнительн\p{L}*)\s+(?:бэк\p{L}*|бек\p{L}*|backend|api|апи|сервер\p{L}*|эндпоинт\p{L}*|маршрут\p{L}*)/iu,
        /\b(?:backend|api|server|endpoint|route)\b[^.!?\n]{0,100}\b(?:create|add|introduce|register)(?:ing)?\s+(?:is\s+)?not\s+(?:needed|required)\b/i,
        /(?:бэк\p{L}*|бек\p{L}*|backend|api|апи|сервер\p{L}*|эндпоинт\p{L}*|маршрут\p{L}*)[^.!?\n]{0,100}(?:создавать|добавлять|регистрировать)\s+не\s+(?:нужно|требуется)/iu,
        /\b(?:do\s+not|don't|dont)\s+(?:touch|change|edit|modify|create|add|introduce|register)\b[^.!?\n]{0,120}\b(?:backend|api|server|auth|authorization|authentication|session|token|cookie|database|db|endpoint|route)\b/i,
        /(?:\u0431\u044d\u043a|\u0431\u0435\u043a|\u0431\u044d\u043a\u0435\u043d\u0434|\u0431\u0435\u043a\u0435\u043d\u0434|\u0430\u043f\u0438|api|\u0441\u0435\u0440\u0432\u0435\u0440|\u044d\u043d\u0434\u043f\u043e\u0438\u043d\u0442|\u043c\u0430\u0440\u0448\u0440\u0443\u0442|\u0430\u0432\u0442\u043e\u0440\u0438\u0437\u0430\u0446|\u0430\u0443\u0442\u0435\u043d\u0442\u0438\u0444|\u0441\u0435\u0441\u0441|\u0442\u043e\u043a\u0435\u043d|\u043a\u0443\u043a\u0438|\u0431\u0430\u0437\u0430|\u0431\u0434)[^.!?\n]{0,120}\u043d\u0435\s+(?:\u0442\u0440\u043e\u0433\u0430\u0439|\u0442\u0440\u043e\u0433\u0430\u0442\u044c|\u043c\u0435\u043d\u044f\u0439|\u043c\u0435\u043d\u044f\u0442\u044c|\u0440\u0435\u0434\u0430\u043a\u0442\u0438\u0440\u0443\u0439|\u0440\u0435\u0434\u0430\u043a\u0442\u0438\u0440\u043e\u0432\u0430\u0442\u044c|\u0438\u0437\u043c\u0435\u043d\u044f\u0439|\u0438\u0437\u043c\u0435\u043d\u044f\u0442\u044c|\u0441\u043e\u0437\u0434\u0430\u0432\u0430\u0439|\u0441\u043e\u0437\u0434\u0430\u0432\u0430\u0442\u044c|\u0434\u043e\u0431\u0430\u0432\u043b\u044f\u0439|\u0434\u043e\u0431\u0430\u0432\u043b\u044f\u0442\u044c|\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u0443\u0439|\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043e\u0432\u0430\u0442\u044c)/i,
        /\u043d\u0435\s+(?:\u0442\u0440\u043e\u0433\u0430\u0439|\u0442\u0440\u043e\u0433\u0430\u0442\u044c|\u043c\u0435\u043d\u044f\u0439|\u043c\u0435\u043d\u044f\u0442\u044c|\u0440\u0435\u0434\u0430\u043a\u0442\u0438\u0440\u0443\u0439|\u0440\u0435\u0434\u0430\u043a\u0442\u0438\u0440\u043e\u0432\u0430\u0442\u044c|\u0438\u0437\u043c\u0435\u043d\u044f\u0439|\u0438\u0437\u043c\u0435\u043d\u044f\u0442\u044c|\u0441\u043e\u0437\u0434\u0430\u0432\u0430\u0439|\u0441\u043e\u0437\u0434\u0430\u0432\u0430\u0442\u044c|\u0434\u043e\u0431\u0430\u0432\u043b\u044f\u0439|\u0434\u043e\u0431\u0430\u0432\u043b\u044f\u0442\u044c|\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u0443\u0439|\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043e\u0432\u0430\u0442\u044c)[^.!?\n]{0,120}(?:\u0431\u044d\u043a|\u0431\u0435\u043a|\u0431\u044d\u043a\u0435\u043d\u0434|\u0431\u0435\u043a\u0435\u043d\u0434|\u0430\u043f\u0438|api|\u0441\u0435\u0440\u0432\u0435\u0440|\u044d\u043d\u0434\u043f\u043e\u0438\u043d\u0442|\u043c\u0430\u0440\u0448\u0440\u0443\u0442|\u0430\u0432\u0442\u043e\u0440\u0438\u0437\u0430\u0446|\u0430\u0443\u0442\u0435\u043d\u0442\u0438\u0444|\u0441\u0435\u0441\u0441|\u0442\u043e\u043a\u0435\u043d|\u043a\u0443\u043a\u0438|\u0431\u0430\u0437\u0430|\u0431\u0434)/i
    ]);
}

function hasRuntimeUiSurfaceTerm(rawTask: string) {
    return matchesAny(rawTask, [
        /\b(?:ui|ux|frontend|front-end|screen|page|layout|visual|design|style|css|button|form|input|modal|card|navigation|nav|navbar|header|topbar|menu|theme|account)\b/i,
        /(?:\u044d\u043a\u0440\u0430\u043d|\u0441\u0442\u0440\u0430\u043d\u0438\u0446|\u0432\u0438\u0437\u0443\u0430\u043b|\u0434\u0438\u0437\u0430\u0439\u043d|\u0432\u043d\u0435\u0448\u043d|\u0441\u0442\u0438\u043b|\u043a\u043d\u043e\u043f|\u0444\u043e\u0440\u043c|\u043f\u043e\u043b\u0435|\u043c\u043e\u0434\u0430\u043b|\u043a\u0430\u0440\u0442\u043e\u0447|\u043d\u0430\u0432\u0438\u0433\u0430\u0446|\u0448\u0430\u043f\u043a|\u0432\u0435\u0440\u0445\u043d\u0435\u0435\s+\u043c\u0435\u043d\u044e|\u043f\u0435\u0440\u0435\u043a\u043b\u044e\u0447\u0430\u0442\u0435\u043b\u044c\s+\u0442\u0435\u043c|\u043a\u043d\u043e\u043f\u043a\u0430\s+\u0430\u043a\u043a\u0430\u0443\u043d\u0442|\u0435\u0434\u0435\u0442\s+\u0432\u043f\u0440\u0430\u0432\u043e)/i
    ]);
}

function hasNoBackendChangeConstraint(rawTask: string) {
    const scopeConstraints = getImplementationScopeConstraints(rawTask);
    if (scopeConstraints.backendProtected) return true;
    if (scopeConstraints.frontendProtected) return false;
    return includesAny(rawTask, [
        "do not change backend",
        "don't change backend",
        "do not modify backend",
        "don't modify backend",
        "keep backend api unchanged",
        "backend api unchanged",
        "keep api unchanged",
        "api unchanged",
        "without changing backend",
        "without backend changes",
        "frontend only",
        "front-end only",
        "ui only",
        "client only",
        "do not touch backend",
        "don't touch backend",
        "do not edit backend",
        "don't edit backend",
        "do not edit api",
        "don't edit api",
        "do not edit server",
        "don't edit server",
        "не редактировать backend",
        "не редактируй backend",
        "не редактировать api",
        "не редактируй api",
        "не редактировать бэк",
        "не редактируй бэк",
        "не редактировать бэкенд",
        "не редактируй бэкенд",
        "не меняй backend",
        "не менять backend",
        "не трогай backend",
        "не трогать backend",
        "не меняй backend api",
        "не менять backend api",
        "не менять api",
        "не меняй api",
        "api не менять",
        "api не трогать",
        "апи не менять",
        "апи не трогать",
        "не менять бэкенд",
        "не трогать бэкенд",
        "не трогай бэкенд",
        "не менять бекенд",
        "не трогать бекенд",
        "не трогай бэк",
        "не трогать бэк",
        "бэк не трогать",
        "бэкенд не трогать",
        "только ui",
        "только ux",
        "только фронт",
        "только frontend",
        "только визуал",
        "только интерфейс"
    ]);
}

function hasNoFrontendChangeConstraint(rawTask: string) {
    return getImplementationScopeConstraints(rawTask).frontendProtected || includesAny(rawTask, [
        "do not change frontend",
        "don't change frontend",
        "do not change ui",
        "don't change ui",
        "backend only",
        "server only",
        "api only",
        "without ui changes",
        "without frontend changes",
        "не менять frontend",
        "не трогать frontend",
        "не менять фронт",
        "не трогать фронт",
        "не менять ui",
        "не трогать ui",
        "ui не менять",
        "ui не меняй",
        "ui не трогать",
        "ui не трогай",
        "frontend не менять",
        "frontend не меняй",
        "frontend не трогать",
        "frontend не трогай",
        "фронт не менять",
        "фронт не меняй",
        "фронт не трогать",
        "фронт не трогай",
        "не менять интерфейс",
        "интерфейс не менять",
        "интерфейс не меняй",
        "интерфейс не трогать",
        "интерфейс не трогай",
        "без изменений ui",
        "без изменений интерфейса",
        "только backend",
        "только бэкенд",
        "только бекенд",
        "только api",
        "только сервер"
    ]);
}

function tokenize(value: string) {
    return normalizeForCompare(value)
        .split(/[^a-zа-яё0-9_.\/-]+/i)
        .map((token) => token.trim())
        .filter((token) => token.length >= 2);
}

function normalizeStringArray(value: unknown) {
    if (!Array.isArray(value)) {
        return [];
    }

    return value
        .filter((item) => {
            const type = typeof item;
            return type === "string" || type === "number" || type === "boolean";
        })
        .map((item) => String(item).trim())
        .filter((item) => item.length > 0 && item !== "[object Object]")
        .slice(0, 40);
}

function mergeUniqueStrings(...arrays: string[][]) {
    return Array.from(
        new Set(arrays.flat().map((item) => item.trim()).filter(Boolean))
    ).slice(0, 48);
}

function extractPathMentionsFromTask(rawTask: string) {
    const mentions: string[] = [];
    const extensions = "ts|tsx|js|jsx|mjs|cjs|css|scss|sass|less|html|json|md|mdx|txt|yml|yaml|toml|sql|prisma|graphql|gql|xml|svg";
    const pathChars = "A-Za-z0-9_ .@()\\[\\]{}+~$!#%&=,;:'`^-";
    const slashPathRegex = new RegExp(
        `(?:^|[\\s(\\[{'"\`])((?:[A-Za-z]:)?[${pathChars}]+(?:[\\\\/][${pathChars}]+)+\\.(?:${extensions}))(?=$|[\\s)\\]}'"\`,;:!?])`,
        "gi"
    );
    const fileNameRegex = new RegExp(`\\b([A-Za-z0-9_@()\\[\\].-]+\\.(?:${extensions}))\\b`, "gi");

    for (const match of rawTask.matchAll(slashPathRegex)) {
        if (match[1]) mentions.push(normalizePath(match[1]));
    }

    for (const match of rawTask.matchAll(fileNameRegex)) {
        if (match[1]) mentions.push(normalizePath(match[1]));
    }

    return Array.from(new Set(mentions)).filter(Boolean).slice(0, 12);
}

function getExistingExplicitPathTargets(rawTask: string, projectTree: string[]): StructuredIntentTarget[] {
    const targets: StructuredIntentTarget[] = [];

    for (const mention of extractPathMentionsFromTask(rawTask)) {
        if (!isExplicitFileTargetMention(rawTask, mention)) continue;

        const matchedPath = projectTree.find((projectPath) => {
            const comparable = normalizeForCompare(projectPath);
            const normalizedMention = normalizeForCompare(mention);
            return comparable === normalizedMention || comparable.endsWith(`/${normalizedMention}`) || normalizedMention.endsWith(`/${comparable}`);
        });

        if (!matchedPath) continue;
        targets.push({
            kind: "explicit_file",
            value: matchedPath,
            path: matchedPath,
            confidence: 0.98,
            evidence: "The user explicitly mentioned this real project path.",
            provenance: "user_confirmed"
        });
    }

    return targets;
}

function mentionsOnlyExplicitScope(rawTask: string) {
    return includesAny(rawTask, [
        "do not change other files",
        "don't change other files",
        "do not touch other files",
        "don't touch other files",
        "only this file",
        "this file only",
        "не менять остальные файлы",
        "не меняй остальные файлы",
        "не трогать остальные файлы",
        "не трогай остальные файлы",
        "остальные файлы не трогать",
        "остальные файлы не менять",
        "только этот файл"
    ]);
}

function inferFallbackProtectedScopes(rawTask: string) {
    const scopes = new Set<string>();
    if (mentionsOnlyExplicitScope(rawTask)) scopes.add("other files");
    if (hasNoBackendChangeConstraint(rawTask)) scopes.add("backend/api");
    if (hasNoFrontendChangeConstraint(rawTask)) scopes.add("frontend/ui");
    return Array.from(scopes);
}

function getDefaultStructuredIntent({
    rawTask,
    taskArea,
    projectTree
}: {
    rawTask: string;
    taskArea: TaskArea;
    projectTree: string[];
}): StructuredTaskIntent {
    const primaryTargets = getExistingExplicitPathTargets(rawTask, projectTree);
    const protectedScopes = inferFallbackProtectedScopes(rawTask);

    return {
        schemaVersion: 1,
        primaryTargets,
        positiveActions: normalizeStringArray([rawTask]).slice(0, 3),
        protectedScopes,
        allowedEditScope: primaryTargets.length > 0 && mentionsOnlyExplicitScope(rawTask)
            ? "explicit_targets_only"
            : primaryTargets.length > 0
                ? "target_with_supporting_context"
                : "unknown",
        needsStyles: taskArea === "ui" ? null : false,
        needsBackend: hasNoBackendChangeConstraint(rawTask)
            ? false
            : taskArea === "backend" || taskArea === "fullstack"
                ? true
                : null,
        ambiguities: [],
        modelNotes: ["Fallback structured intent was inferred from task text and project paths."]
    };
}

function emptyScores(): AreaScores {
    return {
        ui: 0,
        backend: 0,
        fullstack: 0,
        build: 0,
        bugfix: 0,
        refactor: 0,
        docs: 0,
        tests: 0,
        general: 0
    };
}

function bestArea(scores: AreaScores) {
    const entries = Object.entries(scores) as Array<[TaskArea, number]>;
    entries.sort((a, b) => b[1] - a[1]);
    const [area, score] = entries[0] ?? ["general", 0];
    return score > 0 ? { area, score } : { area: "general" as TaskArea, score: 0 };
}

function getSelectedTaskTypeArea(taskType: string): TaskArea {
    const selected = normalizeForCompare(taskType);

    if (selected.includes("ui") || selected.includes("ux") || selected.includes("front")) return "ui";
    if (selected.includes("backend") || selected.includes("server") || selected.includes("api")) return "backend";
    if (selected.includes("fullstack") || selected.includes("full-stack")) return "fullstack";
    if (selected.includes("build") || selected.includes("config")) return "build";
    if (selected.includes("docs")) return "docs";
    if (selected.includes("test")) return "tests";
    if (selected.includes("bugfix")) return "bugfix";
    if (selected.includes("refactor")) return "refactor";

    return "general";
}

function scoreTaskMeaning(rawTask: string, taskType: string) {
    const text = normalizeForCompare(rawTask);
    const scores = emptyScores();

    const hasApi = includesAny(text, ["api", "апи", "endpoint", "эндпоинт", "route", "маршрут"]);
    const hasAuth = includesAny(text, ["auth", "authorization", "authentication", "login", "session", "token", "cookie", "авторизац", "аутентиф", "логин", "сесс", "токен", "куки"]);
    const hasServer = includesAny(text, ["server", "backend", "database", "db", "service", "controller", "webhook", "сервер", "серверный", "бэкенд", "бекенд", "база", "бд", "сервис"]);
    const hasUi = hasRuntimeUiSurfaceTerm(rawTask) || includesAny(text, ["ui", "ux", "screen", "page", "layout", "visual", "design", "style", "css", "button", "form", "input", "focus", "modal", "card", "navigation", "header", "frontend", "component", "экран", "страниц", "визуал", "дизайн", "внешний вид", "кноп", "форма", "пол", "фокус", "модал", "карточ", "навигац", "шапк", "дороже", "чище", "деревян", "дефолт"]);
    const hasBuild = includesAny(text, ["build", "npm run build", "pnpm build", "yarn build", "compile", "compilation", "bundl", "import", "imports", "module not found", "resolve", "alias", "path alias", "tsconfig", "vite", "next build", "eslint", "typecheck", "typescript", "сборк", "билд", "компиляц", "импорт", "импортами", "путями", "алиас", "модул", "ошибка с импортами"]);
    const hasDocs = includesAny(text, ["readme", "docs", "documentation", "guide", "manual", "instructions", "how to run", "setup", "onboarding", "документац", "ридми", "инструкц", "запуск", "запуска", "разработчик", "нового разработчика", "описание", "команды"]);

    if (hasApi || hasAuth || hasServer) scores.backend += 5;
    if (hasApi && hasAuth) scores.backend += 7;
    if (hasAuth && includesAny(text, ["слетает", "expires", "expired", "invalid", "lost", "reset", "перезапуск", "перезапуска", "logout", "logged out"])) {
        scores.backend += 5;
        scores.bugfix += 3;
    }
    if (hasUi) scores.ui += 5;
    if (hasBuild) {
        scores.build += 9;
        scores.bugfix += 2;
    }
    if (hasDocs) scores.docs += 8;
    if (includesAny(text, ["test", "tests", "unit", "e2e", "spec", "coverage", "jest", "vitest", "playwright", "тест", "тесты", "покрытие"])) scores.tests += 7;
    if (includesAny(text, ["bug", "fix", "broken", "error", "crash", "fails", "doesn't work", "not working", "ошибка", "баг", "слом", "падает", "не работает", "краш", "исправь", "почини"])) scores.bugfix += 3;
    if (includesAny(text, ["refactor", "cleanup", "restructure", "rewrite without changing behavior", "рефактор", "почисти", "переструктур", "не меняй логику", "не меняй бизнес-логику"])) scores.refactor += 3;

    const uiAndBackend =
        hasUi &&
        (hasApi || hasServer) &&
        includesAny(text, ["button", "form", "screen", "page", "показывает результат", "кноп", "форма", "экран", "страниц"]) &&
        includesAny(text, ["api", "endpoint", "server", "route", "вызывает сервер", "сервер", "эндпоинт", "маршрут"]);

    if (uiAndBackend) scores.fullstack += 12;

    const noBackendChanges = hasNoBackendChangeConstraint(rawTask);
    const noFrontendChanges = hasNoFrontendChangeConstraint(rawTask);

    if (noBackendChanges) {
        scores.backend -= 12;
        scores.fullstack -= 16;

        if (hasUi) {
            scores.ui += 7;
        }
    }

    if (noFrontendChanges) {
        scores.ui -= 12;
        scores.fullstack -= 12;

        if (hasApi || hasServer) {
            scores.backend += 7;
        }
    }

    const selectedArea = getSelectedTaskTypeArea(taskType);

    if (selectedArea !== "general") {
        scores[selectedArea] += 1;
    }

    if (selectedArea === "ui" && noBackendChanges) {
        scores.ui += 4;
    }

    if (selectedArea === "backend" && noFrontendChanges) {
        scores.backend += 4;
    }

    if (noBackendChanges && hasUi) {
        scores.ui += 10;
        scores.backend -= 10;
        scores.fullstack -= 8;
    }

    return scores;
}

function getFallbackConfidence(area: TaskArea, score: number) {
    if (area === "general" || score <= 0) return 0.45;
    if (score >= 14) return 0.9;
    if (score >= 10) return 0.82;
    if (score >= 7) return 0.72;
    if (score >= 5) return 0.62;
    return 0.5;
}

function getFallbackRiskLevel(area: TaskArea, rawTask: string): TaskRiskLevel {
    const text = normalizeForCompare(rawTask);
    if (area === "docs") return "low";
    if (area === "build") return "high";
    if (area === "backend" || area === "fullstack") {
        return includesAny(text, ["auth", "session", "payment", "database", "авторизац", "сесс", "оплат", "база", "бд"])
            ? "high"
            : "medium";
    }
    return "medium";
}

function extractTaskDomainTerms(rawTask: string) {
    return Array.from(
        new Set(
            tokenize(rawTask).filter((token) => {
                const normalized = normalizeForCompare(token);
                if (normalized.includes("/") || normalized.includes(".")) return false;
                if (STOP_WORDS.has(normalized)) return false;
                if (GENERIC_DOMAIN_WORDS.has(normalized)) return false;
                if (/^\d+$/.test(normalized)) return false;
                return normalized.length >= 3;
            })
        )
    ).slice(0, 12);
}

function groundRecommendedSearchTerms(terms: string[], projectTree: string[]) {
    if (projectTree.length === 0) return terms.slice(0, 24);
    return terms.filter((term) => projectTree.some((projectPath) => normalizeForCompare(projectPath).includes(normalizeForCompare(term)))).slice(0, 24);
}

function meaningfulTaskTokens(rawTask: string) {
    return new Set(
        tokenize(rawTask)
            .map((token) => token.replace(/\.[a-z0-9]+$/i, ""))
            .filter((token) => token.length >= 4)
            .filter((token) => !STOP_WORDS.has(token))
            .filter((token) => !GENERIC_DOMAIN_WORDS.has(token))
    );
}

function hasMeaningfulTaskOverlap(candidateText: string, rawTask: string) {
    const taskTokens = meaningfulTaskTokens(rawTask);
    if (taskTokens.size === 0) {
        return false;
    }

    const candidateTokens = tokenize(candidateText)
        .map((token) => token.replace(/\.[a-z0-9]+$/i, ""))
        .filter((token) => token.length >= 4)
        .filter((token) => !STOP_WORDS.has(token))
        .filter((token) => !GENERIC_DOMAIN_WORDS.has(token));

    return candidateTokens.some((token) => taskTokens.has(token));
}

function addIfTaskMatches(task: string, terms: string[], onMatch: () => void) {
    if (includesAny(task, terms)) onMatch();
}

function buildFallbackIntent({ rawTask, taskType, projectTree = [] }: Pick<AnalyzeTaskIntentInput, "rawTask" | "taskType"> & { projectTree?: string[] }): TaskIntentAnalysis {
    const startedAt = Date.now();
    const task = rawTask.toLowerCase();
    const scores = scoreTaskMeaning(rawTask, taskType);
    const best = bestArea(scores);

    const intentTags = new Set<string>();
    const fileRoleHints = new Set<string>();
    const recommendedSearchTerms = new Set<string>();
    const notes = ["Fallback keyword intent analysis was used.", `Fallback inferred task area: ${best.area}.`];

    addIfTaskMatches(task, ["homepage", "home page", "landing", "main page", "главная", "главную", "главной", "главный экран", "лендинг"], () => {
        intentTags.add("homepage"); fileRoleHints.add("page"); fileRoleHints.add("layout");
        ["home", "layout", "page"].forEach((item) => recommendedSearchTerms.add(item));
    });

    addIfTaskMatches(task, ["design", "visual", "redesign", "cleaner", "premium", "default template", "дизайн", "визуал", "дороже", "чище", "деревян", "дефолт", "освежи"], () => {
        intentTags.add("visual-redesign"); fileRoleHints.add("component"); fileRoleHints.add("layout"); fileRoleHints.add("style");
        ["style", "css", "layout"].forEach((item) => recommendedSearchTerms.add(item));
    });

    addIfTaskMatches(task, ["navigation", "nav", "menu", "button", "buttons", "link", "links", "header", "topbar", "navbar", "навигац", "меню", "кноп", "ссыл", "хедер", "шапк"], () => {
        intentTags.add("navigation-ui"); fileRoleHints.add("component"); fileRoleHints.add("style");
        ["nav", "menu", "button", "header", "topbar", "style"].forEach((item) => recommendedSearchTerms.add(item));
    });

    addIfTaskMatches(task, ["image", "picture", "photo", "asset", "logo", "icon", "favicon", "background", "wallpaper", "screenshot", "media", "banner", "cover", "картин", "изображ", "фото", "логотип", "лого", "икон", "фон", "облож", "баннер"], () => {
        intentTags.add("asset-change"); fileRoleHints.add("asset"); fileRoleHints.add("component"); fileRoleHints.add("style");
        ["public", "assets", "image", "logo", "icon", "favicon", "background", "banner"].forEach((item) => recommendedSearchTerms.add(item));
    });

    addIfTaskMatches(task, ["filter", "filters", "search", "sort", "select", "dropdown", "фильтр", "фильтры", "фильтрация", "поиск", "сортировка", "выбор", "селект"], () => {
        intentTags.add("filtering"); fileRoleHints.add("component"); fileRoleHints.add("state");
        ["filter", "search", "sort", "select", "dropdown"].forEach((item) => recommendedSearchTerms.add(item));
    });

    addIfTaskMatches(task, ["form", "input", "modal", "dialog", "submit", "focus", "форма", "поле", "поля", "инпут", "модал", "окно", "фокус"], () => {
        intentTags.add("form-flow"); fileRoleHints.add("component"); fileRoleHints.add("state"); fileRoleHints.add("style");
        ["form", "input", "modal", "dialog", "focus"].forEach((item) => recommendedSearchTerms.add(item));
    });

    addIfTaskMatches(task, ["backend", "server", "api", "route", "endpoint", "database", "db", "auth", "session", "validation", "бэкенд", "бекенд", "сервер", "апи", "эндпоинт", "маршрут", "база", "бд", "авторизация", "сессия"], () => {
        intentTags.add("backend-flow"); fileRoleHints.add("api"); fileRoleHints.add("route"); fileRoleHints.add("service");
        ["server", "api", "routes", "route", "db", "database", "auth", "session", "validation"].forEach((item) => recommendedSearchTerms.add(item));
    });

    addIfTaskMatches(task, ["build", "npm run build", "compile", "import", "imports", "module not found", "resolve", "alias", "vite", "next", "tsconfig", "eslint", "сборк", "билд", "импорт", "импортами", "путями", "модул", "алиас"], () => {
        intentTags.add("build-config"); fileRoleHints.add("config"); fileRoleHints.add("entry");
        ["package.json", "vite", "next", "tsconfig", "eslint", "config"].forEach((item) => recommendedSearchTerms.add(item));
    });

    addIfTaskMatches(task, ["readme", "docs", "documentation", "guide", "setup", "how to run", "документация", "ридми", "описание", "инструкция", "запуск", "команды", "разработчика"], () => {
        intentTags.add("docs"); fileRoleHints.add("docs"); fileRoleHints.add("config");
        ["README", "package.json", "docs", "AGENTS", "config"].forEach((item) => recommendedSearchTerms.add(item));
    });

    addIfTaskMatches(task, ["test", "tests", "unit", "e2e", "coverage", "тест", "тесты", "покрытие"], () => {
        intentTags.add("tests"); fileRoleHints.add("test");
        ["test", "spec", "__tests__", "tests"].forEach((item) => recommendedSearchTerms.add(item));
    });

    addIfTaskMatches(task, ["fix", "bug", "error", "crash", "broken", "сломалось", "ошибка", "баг", "почини", "не работает", "краш", "падает"], () => {
        intentTags.add("bugfix"); fileRoleHints.add("test");
    });

    const structuredIntent = getDefaultStructuredIntent({
        rawTask,
        taskArea: best.area,
        projectTree
    });
    const confidence = getFallbackConfidence(best.area, best.score);
    const taskUnderstanding = buildFallbackTaskUnderstanding({
        rawTask,
        taskArea: best.area,
        taskType,
        confidence,
        projectTree,
        structuredIntent
    });
    const understandingSearchTerms = groundRecommendedSearchTerms(
        taskUnderstanding.targetHints,
        projectTree
    );

    return {
        taskArea: best.area,
        intentTags: Array.from(intentTags),
        domainTerms: extractTaskDomainTerms(rawTask),
        mentionedEntities: [],
        fileRoleHints: Array.from(fileRoleHints),
        recommendedSearchTerms: mergeUniqueStrings(
            Array.from(recommendedSearchTerms),
            understandingSearchTerms
        ),
        riskLevel: getFallbackRiskLevel(best.area, rawTask),
        confidence,
        notes,
        structuredIntent,
        taskUnderstanding,
        source: "fallback",
        durationMs: getDurationMs(startedAt)
    };
}

function scoreIntentProjectPath(rawTask: string, filePath: string) {
    const task = normalizeForCompare(rawTask);
    const path = normalizeForCompare(filePath);
    const fileName = path.split("/").pop() ?? path;
    const baseName = fileName.replace(/\.[^.]+$/, "");
    let score = 0;

    if (path && task.includes(path)) score += 1200;
    if (fileName.length >= 4 && task.includes(fileName)) score += 900;
    if (baseName.length >= 4 && task.includes(baseName)) score += 760;

    const taskTokens = tokenize(rawTask)
        .map((token) => token.replace(/\.[a-z0-9]+$/i, ""))
        .filter((token) => token.length >= 4)
        .filter((token) => !STOP_WORDS.has(token));

    for (const token of taskTokens) {
        if (path.includes(token)) score += 30 + Math.min(token.length, 16);
    }

    return score;
}

/** Complete original deterministic fallback; no configured analyzer or provider. */
export function buildPureDeterministicTaskIntentFallback(
    input: PureTaskIntentFallbackInput,
): TaskIntentAnalysis {
    return buildFallbackIntent(input);
}

// Internal production reuse: not an alternate classifier, target authority or
// model API. The existing analyzer retains its public entry points and bodies.
export {
    getDurationMs,
    normalizePath,
    normalizeForCompare,
    hasNoBackendChangeConstraint,
    normalizeStringArray,
    mergeUniqueStrings,
    getExistingExplicitPathTargets,
    bestArea,
    getSelectedTaskTypeArea,
    scoreTaskMeaning,
    groundRecommendedSearchTerms,
    hasMeaningfulTaskOverlap,
    buildFallbackIntent,
    scoreIntentProjectPath,
};

