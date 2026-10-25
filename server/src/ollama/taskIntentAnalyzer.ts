import { getAppSettings } from "../settings/settingsService.js";
import {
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
} from "./taskIntentFallbackPure.js";
import {
    isExplicitFileTargetMention
} from "../selection/explicitFileMentions.js";
import {
    beginPerformanceAiCall,
    finishPerformanceAiCall
} from "../performance/performanceTrace.js";
import {
    filterTaskUnderstandingAmbiguities,
    normalizeTaskUnderstanding,
    type TaskUnderstanding
} from "./taskUnderstanding.js";

export type TaskArea =
    | "ui"
    | "backend"
    | "fullstack"
    | "build"
    | "bugfix"
    | "refactor"
    | "docs"
    | "tests"
    | "general";

export type TaskRiskLevel = "low" | "medium" | "high";
export type StructuredIntentTargetKind =
    | "explicit_file"
    | "route"
    | "page"
    | "component"
    | "symbol"
    | "entity"
    | "service"
    | "config"
    | "docs"
    | "asset"
    | "unknown";

export type StructuredIntentAllowedEditScope =
    | "explicit_targets_only"
    | "target_with_supporting_context"
    | "broad_but_safe"
    | "unknown";

export type StructuredIntentTargetProvenance =
    | "user_confirmed"
    | "inventory_exact"
    | "graph_supported"
    | "model_proposed"
    | "ranked_candidate";

export interface StructuredIntentTarget {
    kind: StructuredIntentTargetKind;
    value: string;
    path?: string;
    routePath?: string;
    name?: string;
    confidence: number;
    evidence: string;
    provenance?: StructuredIntentTargetProvenance;
}

export interface StructuredTaskIntent {
    schemaVersion: 1;
    primaryTargets: StructuredIntentTarget[];
    positiveActions: string[];
    protectedScopes: string[];
    allowedEditScope: StructuredIntentAllowedEditScope;
    needsStyles: boolean | null;
    needsBackend: boolean | null;
    ambiguities: string[];
    modelNotes: string[];
}

export interface TaskIntentAnalysis {
    taskArea: TaskArea;
    intentTags: string[];
    domainTerms: string[];
    mentionedEntities: string[];
    fileRoleHints: string[];
    recommendedSearchTerms: string[];
    riskLevel: TaskRiskLevel;
    confidence: number;
    notes: string[];
    structuredIntent: StructuredTaskIntent;
    taskUnderstanding: TaskUnderstanding;
    source: "ollama" | "fallback";
    durationMs: number;
}

interface AnalyzeTaskIntentInput {
    rawTask: string;
    taskType: string;
    targetTool: string;
    project: {
        name: string;
        localPath?: string;
        packageManager?: string | null;
        detectedStack?: string[];
        scripts?: Record<string, string>;
        readinessScore?: number;
    };
    projectTree?: string[];
}

interface OllamaGenerateResponse {
    response?: string;
    load_duration?: number;
    prompt_eval_count?: number;
    prompt_eval_duration?: number;
    eval_count?: number;
    eval_duration?: number;
}

const ALLOWED_TASK_AREAS: TaskArea[] = [
    "ui",
    "backend",
    "fullstack",
    "build",
    "bugfix",
    "refactor",
    "docs",
    "tests",
    "general"
];

const ALLOWED_STRUCTURED_TARGET_KINDS: StructuredIntentTargetKind[] = [
    "explicit_file",
    "route",
    "page",
    "component",
    "symbol",
    "entity",
    "service",
    "config",
    "docs",
    "asset",
    "unknown"
];

const ALLOWED_EDIT_SCOPES: StructuredIntentAllowedEditScope[] = [
    "explicit_targets_only",
    "target_with_supporting_context",
    "broad_but_safe",
    "unknown"
];

function normalizeTaskArea(value: unknown, fallback: TaskArea): TaskArea {
    const rawValue = String(value ?? "").toLowerCase();
    return ALLOWED_TASK_AREAS.includes(rawValue as TaskArea)
        ? (rawValue as TaskArea)
        : fallback;
}

function normalizeRiskLevel(value: unknown, fallback: TaskRiskLevel = "medium"): TaskRiskLevel {
    const rawValue = String(value ?? "").toLowerCase();
    return rawValue === "low" || rawValue === "medium" || rawValue === "high"
        ? rawValue
        : fallback;
}

function normalizeConfidence(value: unknown, fallback = 0.5) {
    const confidence = Number(value);
    return Number.isFinite(confidence)
        ? Math.min(1, Math.max(0, confidence))
        : fallback;
}

function normalizeTargetKind(value: unknown): StructuredIntentTargetKind {
    const normalized = normalizeForCompare(String(value ?? ""));
    return ALLOWED_STRUCTURED_TARGET_KINDS.includes(normalized as StructuredIntentTargetKind)
        ? (normalized as StructuredIntentTargetKind)
        : "unknown";
}

function normalizeAllowedEditScope(value: unknown, fallback: StructuredIntentAllowedEditScope): StructuredIntentAllowedEditScope {
    const normalized = normalizeForCompare(String(value ?? ""));
    return ALLOWED_EDIT_SCOPES.includes(normalized as StructuredIntentAllowedEditScope)
        ? (normalized as StructuredIntentAllowedEditScope)
        : fallback;
}

function normalizeNullableBoolean(value: unknown, fallback: boolean | null = null) {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
        const normalized = normalizeForCompare(value);
        if (["true", "yes", "1"].includes(normalized)) return true;
        if (["false", "no", "0"].includes(normalized)) return false;
    }
    return fallback;
}

function normalizeShortString(value: unknown, fallback = "") {
    return String(value ?? fallback).trim().replace(/\s+/g, " ").slice(0, 220);
}

function projectHasPath(projectTree: string[], pathValue: string) {
    const normalized = normalizeForCompare(pathValue);
    return projectTree.some((projectPath) => normalizeForCompare(projectPath) === normalized);
}

function pathAppearsInProject(projectTree: string[], pathValue: string) {
    const normalized = normalizeForCompare(pathValue);
    if (!normalized) return false;
    return projectTree.some((projectPath) => {
        const comparable = normalizeForCompare(projectPath);
        return comparable === normalized || comparable.endsWith(`/${normalized}`) || normalized.endsWith(`/${comparable}`);
    });
}

function termAppearsInTaskOrProject(term: string, rawTask: string, projectTree: string[]) {
    const normalizedTerm = normalizeForCompare(term);
    if (normalizedTerm.length < 2) return false;
    if (normalizeForCompare(rawTask).includes(normalizedTerm)) return true;
    return projectTree.some((projectPath) => normalizeForCompare(projectPath).includes(normalizedTerm));
}

function groundTermsToTaskOrProject(terms: string[], rawTask: string, projectTree: string[]) {
    return terms.filter((term) => termAppearsInTaskOrProject(term, rawTask, projectTree)).slice(0, 24);
}

function taskMentionsPath(rawTask: string, filePath: string) {
    const task = normalizeForCompare(rawTask);
    const pathValue = normalizeForCompare(filePath);
    const fileName = pathValue.split("/").pop() ?? pathValue;
    if (!pathValue || !fileName) return false;

    if (pathValue.includes("/") && task.includes(pathValue)) return true;

    const escapedFileName = fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mentioned = new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escapedFileName}(?:$|[^\\p{L}\\p{N}_])`, "iu").test(rawTask);
    return mentioned && isExplicitFileTargetMention(rawTask, fileName);
}

function getStructuredObject(data: Record<string, unknown>) {
    const structured = data.structuredIntent ?? data.structured ?? data.intent;
    return structured && typeof structured === "object" && !Array.isArray(structured)
        ? structured as Record<string, unknown>
        : data;
}

function normalizeStructuredTarget(value: unknown, rawTask: string, projectTree: string[]): StructuredIntentTarget | null {
    if (!value || typeof value !== "object") {
        if (typeof value === "string" && value.trim()) {
            const existsInInventory = pathAppearsInProject(projectTree, value);
            if (existsInInventory && !isExplicitFileTargetMention(rawTask, value)) {
                return null;
            }
            const userConfirmed = existsInInventory
                ? taskMentionsPath(rawTask, value)
                : normalizeForCompare(rawTask).includes(normalizeForCompare(value));
            return {
                kind: existsInInventory ? "explicit_file" : "entity",
                value: normalizeShortString(value),
                path: existsInInventory ? normalizePath(value) : undefined,
                confidence: userConfirmed ? 0.9 : 0.58,
                evidence: userConfirmed
                    ? "The user explicitly named this target."
                    : "Model returned a target that still needs project evidence.",
                provenance: userConfirmed
                    ? "user_confirmed"
                    : existsInInventory
                        ? "inventory_exact"
                        : "model_proposed"
            };
        }
        return null;
    }

    const row = value as Record<string, unknown>;
    const rawPath = normalizeShortString(row.path ?? row.file ?? row.filePath ?? row.relativePath);
    const rawRoute = normalizeShortString(row.routePath ?? row.route);
    const rawValue = normalizeShortString(row.value ?? row.name ?? row.target ?? row.label ?? rawPath ?? rawRoute);
    const kind = rawPath ? "explicit_file" : normalizeTargetKind(row.kind ?? row.type);
    const confidence = normalizeConfidence(row.confidence, 0.62);
    const evidence = normalizeShortString(row.evidence ?? row.reason, "Model identified this target from the task.");

    if (!rawValue && !rawPath && !rawRoute) return null;

    if (rawPath && !pathAppearsInProject(projectTree, rawPath)) {
        return null;
    }

    if (rawPath && !isExplicitFileTargetMention(rawTask, rawPath)) {
        return null;
    }

    if (
        !rawPath &&
        kind === "explicit_file" &&
        !isExplicitFileTargetMention(rawTask, rawValue)
    ) {
        return null;
    }

    if (
        rawPath &&
        !taskMentionsPath(rawTask, rawPath) &&
        !hasMeaningfulTaskOverlap([rawValue, rawRoute, normalizeShortString(row.name), evidence].join(" "), rawTask)
    ) {
        return null;
    }

    const groundedValue =
        rawPath ||
        rawRoute ||
        (termAppearsInTaskOrProject(rawValue, rawTask, projectTree) ? rawValue : "");

    if (!groundedValue) return null;

    const userNamedPath = Boolean(rawPath && taskMentionsPath(rawTask, rawPath));
    const userNamedRoute = Boolean(
        rawRoute && normalizeForCompare(rawTask).includes(normalizeForCompare(rawRoute)),
    );
    const userNamedValue = Boolean(
        !rawPath &&
        rawValue &&
        normalizeForCompare(rawTask).includes(normalizeForCompare(rawValue)) &&
        (kind !== "explicit_file" || isExplicitFileTargetMention(rawTask, rawValue)),
    );
    const provenance: StructuredIntentTargetProvenance =
        userNamedPath || userNamedRoute || userNamedValue
            ? "user_confirmed"
            : rawPath
                ? "inventory_exact"
                : "model_proposed";

    return {
        kind,
        value: groundedValue,
        path: rawPath || undefined,
        routePath: rawRoute || undefined,
        name: normalizeShortString(row.name) || undefined,
        confidence: provenance === "model_proposed" ? Math.min(confidence, 0.62) : confidence,
        evidence,
        provenance
    };
}

function normalizeStructuredTargets(value: unknown, rawTask: string, projectTree: string[]) {
    const rawTargets = Array.isArray(value) ? value : [];
    const seen = new Set<string>();
    const targets: StructuredIntentTarget[] = [];

    for (const item of rawTargets) {
        const target = normalizeStructuredTarget(item, rawTask, projectTree);
        if (!target) continue;

        const key = normalizeForCompare([target.kind, target.path, target.routePath, target.value].filter(Boolean).join(":"));
        if (!key || seen.has(key)) continue;
        seen.add(key);
        targets.push(target);
    }

    return targets.slice(0, 8);
}

function mergeStructuredTargets(...groups: StructuredIntentTarget[][]) {
    const seen = new Set<string>();
    const targets: StructuredIntentTarget[] = [];

    for (const group of groups) {
        for (const target of group) {
            const key = normalizeForCompare([target.kind, target.path, target.routePath, target.value].filter(Boolean).join(":"));
            if (!key || seen.has(key)) continue;
            seen.add(key);
            targets.push(target);
        }
    }

    return targets
        .sort((a, b) => b.confidence - a.confidence)
        .slice(0, 10);
}

function normalizeStructuredIntent(
    data: Record<string, unknown>,
    fallback: StructuredTaskIntent,
    rawTask: string,
    projectTree: string[]
): StructuredTaskIntent {
    const structured = getStructuredObject(data);
    const modelTargets = normalizeStructuredTargets(
        structured.primaryTargets ?? structured.targets ?? structured.targetFiles ?? structured.relevantTargets,
        rawTask,
        projectTree
    );
    const fallbackTargets = getExistingExplicitPathTargets(rawTask, projectTree);
    const allowedEditScope = normalizeAllowedEditScope(structured.allowedEditScope ?? structured.editScope, fallback.allowedEditScope);
    const protectedScopes = mergeUniqueStrings(
        fallback.protectedScopes,
        normalizeStringArray(structured.protectedScopes ?? structured.constraints ?? structured.doNotTouch)
    );

    return {
        schemaVersion: 1,
        primaryTargets: mergeStructuredTargets(fallbackTargets, modelTargets, fallback.primaryTargets),
        positiveActions: mergeUniqueStrings(
            normalizeStringArray(structured.positiveActions ?? structured.actions),
            fallback.positiveActions
        ).slice(0, 12),
        protectedScopes,
        allowedEditScope,
        needsStyles: normalizeNullableBoolean(structured.needsStyles, fallback.needsStyles),
        needsBackend: hasNoBackendChangeConstraint(rawTask)
            ? false
            : normalizeNullableBoolean(structured.needsBackend, fallback.needsBackend),
        ambiguities: filterTaskUnderstandingAmbiguities(
            mergeUniqueStrings(
                fallback.ambiguities,
                normalizeStringArray(structured.ambiguities ?? structured.questions)
            )
        ).slice(0, 12),
        modelNotes: mergeUniqueStrings(
            normalizeStringArray(structured.modelNotes ?? structured.notes),
            fallback.modelNotes
        ).slice(0, 12)
    };
}

/** Deterministic production fallback used by offline, no-provider validation. */
export function buildDeterministicTaskIntentFallback(
    input: Pick<AnalyzeTaskIntentInput, "rawTask" | "taskType"> & { projectTree?: string[] }
): TaskIntentAnalysis {
    return buildFallbackIntent(input);
}

function cleanupJsonCandidate(value: string) {
    return value
        .replace(/^```(?:json)?/i, "")
        .replace(/```$/i, "")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|\s)\/\/.*$/gm, "$1")
        .replace(/,\s*([}\]])/g, "$1")
        .trim();
}

function parseJsonCandidate(value: string) {
    const candidate = cleanupJsonCandidate(value);
    try { return JSON.parse(candidate); } catch { return null; }
}

function extractBalancedJsonFragments(value: string) {
    const fragments: string[] = [];
    const openers = new Set(["{", "["]);
    const closerFor: Record<string, string> = { "{": "}", "[": "]" };

    for (let start = 0; start < value.length; start += 1) {
        const opener = value[start];
        if (!openers.has(opener)) continue;

        const expectedClosers = [closerFor[opener]];
        let inString = false;
        let quote = "";
        let escaped = false;

        for (let index = start + 1; index < value.length; index += 1) {
            const char = value[index];

            if (inString) {
                if (escaped) {
                    escaped = false;
                    continue;
                }

                if (char === "\\") {
                    escaped = true;
                    continue;
                }

                if (char === quote) {
                    inString = false;
                    quote = "";
                }

                continue;
            }

            if (char === '"') {
                inString = true;
                quote = char;
                continue;
            }

            if (openers.has(char)) {
                expectedClosers.push(closerFor[char]);
                continue;
            }

            const expected = expectedClosers[expectedClosers.length - 1];
            if (char === expected) {
                expectedClosers.pop();
                if (expectedClosers.length === 0) {
                    fragments.push(value.slice(start, index + 1));
                    break;
                }
            }
        }
    }

    return fragments;
}

function extractJsonObject(value: string) {
    const trimmed = value.trim();
    const direct = parseJsonCandidate(trimmed);
    if (direct && typeof direct === "object" && !Array.isArray(direct)) return direct;

    const fenced = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
        .map((match) => match[1])
        .map(parseJsonCandidate)
        .find((item) => item && typeof item === "object" && !Array.isArray(item));
    if (fenced) return fenced;

    for (const fragment of extractBalancedJsonFragments(trimmed)) {
        const parsed = parseJsonCandidate(fragment);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    }

    return null;
}

function normalizeIntentResult(value: unknown, fallback: TaskIntentAnalysis, rawTask: string, taskType: string, projectTree: string[]): TaskIntentAnalysis {
    if (!value || typeof value !== "object") return fallback;

    const data = value as Record<string, unknown>;
    const modelTaskArea = normalizeTaskArea(data.taskArea, fallback.taskArea);
    const modelConfidence = normalizeConfidence(data.confidence, fallback.confidence);

    const trustFallbackArea =
        fallback.taskArea !== "general" &&
        (
            fallback.confidence >= 0.7 ||
            fallback.taskArea === "backend" ||
            fallback.taskArea === "build" ||
            fallback.taskArea === "fullstack" ||
            fallback.taskArea === "docs"
        );

    const finalTaskArea = trustFallbackArea ? fallback.taskArea : modelTaskArea;
    const mergedDomainTerms = mergeUniqueStrings(fallback.domainTerms, normalizeStringArray(data.domainTerms));
    const mergedMentionedEntities = mergeUniqueStrings(fallback.mentionedEntities, normalizeStringArray(data.mentionedEntities));
    const mergedRecommendedSearchTerms = mergeUniqueStrings(fallback.recommendedSearchTerms, normalizeStringArray(data.recommendedSearchTerms));
    const groundedRecommendedSearchTerms = groundRecommendedSearchTerms(mergedRecommendedSearchTerms, projectTree);
    const structuredIntent = normalizeStructuredIntent(data, fallback.structuredIntent, rawTask, projectTree);
    const taskUnderstanding = normalizeTaskUnderstanding({
        modelValue: data,
        fallback: fallback.taskUnderstanding,
        rawTask,
        taskArea: finalTaskArea,
        taskType,
        confidence: Math.max(fallback.confidence, modelConfidence),
        projectTree,
        structuredIntent
    });
    const understandingSearchTerms = groundRecommendedSearchTerms(
        taskUnderstanding.targetHints,
        projectTree
    );

    return {
        taskArea: finalTaskArea,
        intentTags: mergeUniqueStrings(fallback.intentTags, normalizeStringArray(data.intentTags)),
        domainTerms: groundTermsToTaskOrProject(mergedDomainTerms, rawTask, projectTree),
        mentionedEntities: groundTermsToTaskOrProject(mergedMentionedEntities, rawTask, projectTree),
        fileRoleHints: mergeUniqueStrings(fallback.fileRoleHints, normalizeStringArray(data.fileRoleHints)),
        recommendedSearchTerms: mergeUniqueStrings(
            groundedRecommendedSearchTerms.length > 0
                ? groundedRecommendedSearchTerms
                : fallback.recommendedSearchTerms,
            understandingSearchTerms
        ),
        riskLevel: normalizeRiskLevel(data.riskLevel, fallback.riskLevel),
        confidence: Math.max(fallback.confidence, modelConfidence),
        structuredIntent,
        taskUnderstanding,
        notes: mergeUniqueStrings(
            normalizeStringArray(data.notes),
            fallback.notes,
            [
                structuredIntent.primaryTargets.length > 0
                    ? `Structured intent contains ${structuredIntent.primaryTargets.length} validated primary target(s).`
                    : "Structured intent did not contain validated primary targets.",
                `Task understanding readiness: ${taskUnderstanding.readiness}; action: ${taskUnderstanding.action}.`,
                trustFallbackArea && modelTaskArea !== fallback.taskArea
                ? `Model taskArea "${modelTaskArea}" was overridden by stronger task-text inference "${fallback.taskArea}".`
                : "Ollama intent was merged with grounded fallback analysis."
            ]
        ),
        source: "ollama",
        durationMs: fallback.durationMs
    };
}

export const TASK_UNDERSTANDING_INITIAL_NUM_PREDICT = 520;
export const TASK_UNDERSTANDING_REPAIR_NUM_PREDICT = 360;
export const TASK_UNDERSTANDING_PROJECT_PATH_LIMIT = 40;

function isRepresentativeIntentProjectPath(filePath: string) {
    const path = normalizeForCompare(filePath);
    if (!path) return false;
    if (/(?:^|\/)(?:node_modules|dist|build|coverage|\.git|\.vite)(?:\/|$)/u.test(path)) {
        return false;
    }
    if (/(?:^|\/)\.env(?:\.|$)/u.test(path)) return false;
    if (/\.(?:sqlite|sqlite3|db|png|jpe?g|gif|webp|ico|pdf|zip|7z|tar|gz|exe|dll|so|dylib)$/u.test(path)) {
        return false;
    }
    return true;
}

function isUiIntentProjectPath(filePath: string) {
    const path = normalizeForCompare(filePath);
    return /(?:^|\/)(?:apps?\/desktop\/renderer|renderer|frontend|client|pages?|components?|styles?)(?:\/|$)/u.test(path);
}

function isBackendIntentProjectPath(filePath: string) {
    const path = normalizeForCompare(filePath);
    return /(?:^|\/)(?:server|backend|api|routes?|services?|controllers?|database|db|models?|schemas?)(?:\/|$)/u.test(path);
}

function scoreRepresentativeIntentProjectPath(
    filePath: string,
    taskArea: TaskArea,
) {
    const path = normalizeForCompare(filePath);
    let score = 0;
    if (path.includes("/src/") || path.startsWith("src/")) score += 45;
    if (/\.(?:ts|tsx|js|jsx|mjs|cjs|svelte|vue|py|go|rs|java|kt|cs)$/u.test(path)) score += 30;
    if (/(?:^|\/)(?:pages?|components?|routes?|services?|controllers?|models?|schemas?|stores?|state|config|tests?)(?:\/|$)/u.test(path)) score += 18;

    const isUi = isUiIntentProjectPath(path);
    const isBackend = isBackendIntentProjectPath(path);
    const isBuild = /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|vite\.config\.[^/]+|eslint[^/]*|docker-compose\.ya?ml|\.github)(?:\/|$)/u.test(path);
    const isDocs = /(?:^|\/)(?:docs?|readme\.md|agents\.md|changelog\.md)(?:\/|$)/u.test(path);
    const isTest = /(?:^|\/)(?:tests?|__tests__)(?:\/|$)|\.(?:test|spec)\.[^.]+$/u.test(path);

    if (taskArea === "ui" && isUi) score += 130;
    if (taskArea === "backend" && isBackend) score += 130;
    if (taskArea === "fullstack" && (isUi || isBackend)) score += 72;
    if (taskArea === "build" && isBuild) score += 110;
    if (taskArea === "docs" && isDocs) score += 110;
    if (taskArea === "tests" && isTest) score += 110;
    if (taskArea === "bugfix" && (isTest || isUi || isBackend)) score += 32;
    if (taskArea === "refactor" && (isUi || isBackend)) score += 32;

    if (/(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|vite\.config\.[^/]+|readme\.md|agents\.md)$/u.test(path)) score += 10;
    return score;
}

export function buildCompactIntentProjectTreeSnapshot(
    rawTask: string,
    projectTree: string[],
    limit = TASK_UNDERSTANDING_PROJECT_PATH_LIMIT,
    taskType = "general",
) {
    const safeLimit = Math.max(1, Math.min(limit, TASK_UNDERSTANDING_PROJECT_PATH_LIMIT));
    const normalized = Array.from(
        new Set(projectTree.map((path) => normalizePath(path)).filter(Boolean))
    );
    const scored = normalized
        .map((path, index) => ({
            path,
            index,
            score: scoreIntentProjectPath(rawTask, path)
        }))
        .sort((left, right) => right.score - left.score || left.index - right.index);
    const scoredArea = bestArea(scoreTaskMeaning(rawTask, taskType)).area;
    const selectedArea = getSelectedTaskTypeArea(taskType);
    const inferredArea =
        selectedArea !== "general" ? selectedArea : scoredArea;
    const representative = normalized
        .map((path, index) => ({
            path,
            index,
            score: scoreRepresentativeIntentProjectPath(path, inferredArea)
        }))
        .sort((left, right) => right.score - left.score || left.index - right.index);

    const result: string[] = [];
    const seen = new Set<string>();
    const add = (path: string) => {
        const key = normalizeForCompare(path);
        if (!key || seen.has(key) || result.length >= safeLimit) return;
        seen.add(key);
        result.push(path);
    };

    for (const item of scored) {
        if (item.score <= 0) break;
        add(item.path);
    }

    // Fullstack understanding should see at least a small sample from both
    // client and server layers even when the project tree is heavily skewed
    // toward one side.
    if (inferredArea === "fullstack") {
        for (const item of representative.filter((entry) =>
            isUiIntentProjectPath(entry.path),
        ).slice(0, 6)) {
            if (isRepresentativeIntentProjectPath(item.path)) add(item.path);
        }
        for (const item of representative.filter((entry) =>
            isBackendIntentProjectPath(entry.path),
        ).slice(0, 6)) {
            if (isRepresentativeIntentProjectPath(item.path)) add(item.path);
        }
    }

    // Understanding is not the file selector. When no path is named directly,
    // keep a small representative tree sample so the model can ground generic
    // page/service/config terms without serializing the entire project. Paths
    // that are secret-like, generated, binary, or runtime data are not useful
    // representative context, but an explicitly named path can still appear in
    // the scored block above.
    for (const item of representative) {
        if (isRepresentativeIntentProjectPath(item.path)) add(item.path);
    }

    return result;
}

export function buildIntentPrompt({ rawTask, taskType, targetTool, project, projectTree = [] }: AnalyzeTaskIntentInput) {
    const compactTree = buildCompactIntentProjectTreeSnapshot(
        rawTask,
        projectTree,
        TASK_UNDERSTANDING_PROJECT_PATH_LIMIT,
        taskType,
    );
    const omittedPathCount = Math.max(0, projectTree.length - compactTree.length);

    return `
You are ContextForge's semantic task analyzer.
Return one compact JSON object only. No Markdown, explanations, or extra keys.

Backend authority:
- The backend derives readiness, canProceed, missing information, exact literal values, clarification questions, tags, search terms, and final safety decisions.
- Do not repeat the full task, project tree, or long reasoning.

Rules:
- Classify the actual task: ui, backend, fullstack, build, bugfix, refactor, docs, tests, or general.
- A backend/API mention used only as a "do not change" constraint does not make a UI task fullstack.
- Targets must be present in the user task or relevant project paths. Never invent paths, routes, symbols, or services.
- interpretationRisk: objective for concrete outcomes, subjective for taste/polish/aesthetics, uncertain only when meaning is unclear.
- changeDefinition: exact only for a literal supplied value, bounded for a specific transformation, open_ended for materially different valid implementations.
- Maximums: 2 primaryTargets, 3 targetHints, 4 positiveActions, 4 protectedScopes, 3 ambiguities. Keep every string under 120 characters.
- Use empty arrays instead of guesses. Keep the complete response under 360 tokens.

Return exactly this shape:
{
  "taskArea": "ui|backend|fullstack|build|bugfix|refactor|docs|tests|general",
  "riskLevel": "low|medium|high",
  "confidence": 0.8,
  "taskUnderstanding": {
    "goal": "short grounded goal",
    "action": "create|update|replace|remove|fix|refactor|review|test|document|configure|investigate|unknown",
    "targetHints": [],
    "interpretationRisk": "objective|subjective|uncertain",
    "changeDefinition": "exact|bounded|open_ended"
  },
  "structuredIntent": {
    "primaryTargets": [
      {
        "kind": "explicit_file|route|page|component|symbol|entity|service|config|docs|asset|unknown",
        "value": "grounded target",
        "path": "real relative path or empty string",
        "routePath": "real route or empty string",
        "name": "real name or empty string",
        "confidence": 0.8
      }
    ],
    "positiveActions": [],
    "protectedScopes": [],
    "allowedEditScope": "explicit_targets_only|target_with_supporting_context|broad_but_safe|unknown",
    "needsStyles": null,
    "needsBackend": null,
    "ambiguities": []
  }
}

Selected task type: ${taskType}
Target tool: ${targetTool}
User task: ${rawTask}
Project: ${project.name}
Package manager: ${project.packageManager ?? "unknown"}
Stack: ${(project.detectedStack ?? []).slice(0, 12).join(", ") || "unknown"}
Relevant project paths (${compactTree.length}/${projectTree.length}; ${omittedPathCount} omitted):
${compactTree.join("\n") || "(none)"}
`.trim();
}

export function buildIntentRepairPrompt(rawResponse: string) {
    return `
Repair the response into one compact JSON object only. No Markdown or extra keys.
Keep strings short and arrays small. Do not invent project details.

Required shape:
{
  "taskArea": "ui|backend|fullstack|build|bugfix|refactor|docs|tests|general",
  "riskLevel": "low|medium|high",
  "confidence": 0.8,
  "taskUnderstanding": {
    "goal": "",
    "action": "create|update|replace|remove|fix|refactor|review|test|document|configure|investigate|unknown",
    "targetHints": [],
    "interpretationRisk": "objective|subjective|uncertain",
    "changeDefinition": "exact|bounded|open_ended"
  },
  "structuredIntent": {
    "primaryTargets": [],
    "positiveActions": [],
    "protectedScopes": [],
    "allowedEditScope": "explicit_targets_only|target_with_supporting_context|broad_but_safe|unknown",
    "needsStyles": null,
    "needsBackend": null,
    "ambiguities": []
  }
}

Invalid response:
${rawResponse.slice(0, 3200)}
`.trim();
}

async function requestOllamaJson({
    ollamaUrl,
    model,
    prompt,
    numPredict,
    purpose
}: {
    ollamaUrl: string;
    model: string;
    prompt: string;
    numPredict: number;
    purpose: string;
}) {
    const aiCall = beginPerformanceAiCall({
        purpose,
        provider: "ollama",
        model,
        promptChars: prompt.length,
        responseFormat: "json",
        numPredict
    });

    try {
        const response = await fetch(`${ollamaUrl.replace(/\/$/, "")}/api/generate`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model,
                prompt,
                stream: false,
                format: "json",
                options: { temperature: 0, num_predict: numPredict }
            })
        });

        if (!response.ok) {
            finishPerformanceAiCall(aiCall, {
                success: false,
                httpStatus: response.status,
                errorCode: "http_error"
            });
            return {
                ok: false as const,
                status: response.status,
                raw: ""
            };
        }

        const data = (await response.json()) as OllamaGenerateResponse;
        const raw = String(data.response ?? "");
        const nsToMs = (value: number | undefined) =>
            typeof value === "number" ? value / 1_000_000 : null;

        finishPerformanceAiCall(aiCall, {
            success: Boolean(raw.trim()),
            httpStatus: response.status,
            responseChars: raw.length,
            modelLoadMs: nsToMs(data.load_duration),
            promptEvalMs: nsToMs(data.prompt_eval_duration),
            generationMs: nsToMs(data.eval_duration),
            promptTokens: data.prompt_eval_count ?? null,
            responseTokens: data.eval_count ?? null,
            errorCode: raw.trim() ? null : "empty_response"
        });

        return {
            ok: true as const,
            status: response.status,
            raw,
            json: extractJsonObject(raw)
        };
    } catch (error) {
        finishPerformanceAiCall(aiCall, {
            success: false,
            errorCode:
                error instanceof Error && error.name === "TimeoutError"
                    ? "timeout"
                    : "request_error"
        });
        throw error;
    }
}

export async function analyzeTaskIntent(input: AnalyzeTaskIntentInput): Promise<TaskIntentAnalysis> {
    const startedAt = Date.now();
    const fallback = buildFallbackIntent({
        rawTask: input.rawTask,
        taskType: input.taskType,
        projectTree: input.projectTree ?? []
    });
    const settings = await getAppSettings();

    if (settings.generationMode !== "ollama" || !settings.defaultOllamaModel) {
        return { ...fallback, durationMs: getDurationMs(startedAt) };
    }

    try {
        const firstAttempt = await requestOllamaJson({
            ollamaUrl: settings.ollamaUrl,
            model: settings.defaultOllamaModel,
            prompt: buildIntentPrompt(input),
            numPredict: TASK_UNDERSTANDING_INITIAL_NUM_PREDICT,
            purpose: "task_understanding_initial"
        });

        if (!firstAttempt.ok) {
            return {
                ...fallback,
                durationMs: getDurationMs(startedAt),
                notes: [...fallback.notes, `Ollama intent analyzer responded with status ${firstAttempt.status}.`]
            };
        }

        let json = firstAttempt.json;
        const repairNotes: string[] = [];
        if (!json) {
            const repairAttempt = await requestOllamaJson({
                ollamaUrl: settings.ollamaUrl,
                model: settings.defaultOllamaModel,
                prompt: buildIntentRepairPrompt(firstAttempt.raw),
                numPredict: TASK_UNDERSTANDING_REPAIR_NUM_PREDICT,
                purpose: "task_understanding_repair"
            });

            if (repairAttempt.ok && repairAttempt.json) {
                json = repairAttempt.json;
                repairNotes.push("Ollama intent JSON was repaired after an invalid first response.");
            } else {
                repairNotes.push("Ollama intent analyzer returned invalid JSON and repair did not produce valid JSON.");
            }
        }

        const normalized = normalizeIntentResult(json, fallback, input.rawTask, input.taskType, input.projectTree ?? []);

        return {
            ...normalized,
            durationMs: getDurationMs(startedAt),
            notes: [...repairNotes, ...(normalized.notes.length > 0 ? normalized.notes : ["Ollama intent analysis completed."])]
        };
    } catch (error) {
        return {
            ...fallback,
            durationMs: getDurationMs(startedAt),
            notes: [
                ...fallback.notes,
                error instanceof Error ? `Ollama intent analyzer failed: ${error.message}` : "Ollama intent analyzer failed."
            ]
        };
    }
}
