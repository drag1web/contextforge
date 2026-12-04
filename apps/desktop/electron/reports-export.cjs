const { buildStoredZipBytes } = require("./stored-report-zip.cjs");

const invalid = () => { throw new Error("reports_export_invalid"); };
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hasFields = (value, fields) => isRecord(value) && Object.keys(value).length === fields.length &&
  fields.every(key => Object.hasOwn(value, key));
const integer = (value, maximum) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;
const iso = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const runId = /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|validation-\d{13}-[a-f0-9]{1,14})$/u;
const caseId = /^[a-z][a-z0-9]{0,11}(?:[-_][a-z0-9]{1,12}){0,3}$/iu;
const privateId = /secret|token|password|credential|passwd|(?:^|[-_])key(?:[-_]|$)|(?:^|[-_])(?:gh[pousr]|sk|pk|akia|asia|xox[baprs])(?:[-_]|$)/iu;
const statuses = ["passed", "failed", "observed", "error", "skipped"];
const checkKeys = [
  "understandingReadiness", "interactionAction", "qualityStatus", "executionMode", "effectiveTaskArea",
  "selectedPaths", "excludedPaths", "authorizedTargets", "minQualityScore", "maxQualityScore", "maxWarnings", "maxDurationMs",
];
const metricEnums = {
  understandingReadiness: ["ready", "review", "needs_clarification"],
  interactionAction: ["continue", "review", "clarify"],
  qualityStatus: ["ready", "warning", "blocked"],
  executionMode: ["implementation", "investigation", "review", "clarification", "blocked", "analysis", "verification", "navigation", "inspect"],
  effectiveTaskArea: ["general", "ui", "backend", "fullstack", "build", "bugfix", "refactor", "docs", "tests"],
};
const countKeys = ["selectedFileCount", "authorizedTargetCount", "warningCount", "blockingReasonCount"];

function parseMetrics(actual) {
  if (actual === null) return null;
  if (!hasFields(actual, [...Object.keys(metricEnums), ...countKeys, "qualityScore"])) invalid();
  const result = {};
  for (const [key, values] of Object.entries(metricEnums)) {
    if (actual[key] !== null && typeof actual[key] !== "string") invalid();
    result[key] = values.includes(actual[key]) ? actual[key] : null;
  }
  for (const key of countKeys) {
    if (!integer(actual[key], 10_000)) invalid();
    result[key] = actual[key];
  }
  if (actual.qualityScore !== null && (!Number.isFinite(actual.qualityScore) || actual.qualityScore < 0 || actual.qualityScore > 100)) invalid();
  result.qualityScore = actual.qualityScore;
  return result;
}

function parseCase(item, index) {
  if (!hasFields(item, ["id", "status", "durationMs", "checks", "actual"]) ||
      typeof item.id !== "string" || item.id.length > 120 || !statuses.includes(item.status) ||
      !integer(item.durationMs, 86_400_000) || !Array.isArray(item.checks) || item.checks.length > checkKeys.length) invalid();
  const checks = item.checks.map(check => {
    if (!hasFields(check, ["key", "passed"]) || !checkKeys.includes(check.key) || typeof check.passed !== "boolean") invalid();
    return { key: check.key, passed: check.passed };
  });
  const id = caseId.test(item.id) && !privateId.test(item.id) ? item.id : "case:" + (index + 1);
  return { id, status: item.status, durationMs: item.durationMs, checks, actual: parseMetrics(item.actual) };
}

function parseRun(input) {
  if (!hasFields(input, ["runId", "startedAt", "finishedAt", "durationMs", "cancelled", "results"]) ||
      typeof input.runId !== "string" || !runId.test(input.runId) || !iso(input.startedAt) || !iso(input.finishedAt) ||
      input.startedAt > input.finishedAt || !integer(input.durationMs, 86_400_000) ||
      typeof input.cancelled !== "boolean" || !Array.isArray(input.results) || input.results.length < 1 || input.results.length > 50) invalid();
  const results = Array.from(input.results, parseCase);
  const summary = { total: results.length, passed: 0, failed: 0, observed: 0, errors: 0, skipped: 0 };
  for (const item of results) summary[item.status === "error" ? "errors" : item.status]++;
  return { format: "contextforge.validation-run", version: 1, runId: input.runId,
    startedAt: input.startedAt, finishedAt: input.finishedAt, durationMs: input.durationMs,
    cancelled: input.cancelled, results, summary };
}

function parseReportExport(input, language, date = new Date()) {
  if (!["ru", "en"].includes(language) || !isRecord(input)) invalid();
  if (input.kind === "workspace" && hasFields(input, ["kind", "format"]) && ["md", "txt"].includes(input.format)) {
    return { kind: input.kind, format: input.format, date, fileName: "contextforge-workspace-report-" + date.toISOString().slice(0, 10) + "." + input.format };
  }
  if (input.kind === "manifest" && hasFields(input, ["kind"])) {
    return { kind: input.kind, format: "json", fileName: "contextforge-validation-manifest.example.json" };
  }
  if (input.kind === "validation" && hasFields(input, ["kind", "run"])) {
    const run = parseRun(input.run);
    return { kind: input.kind, format: "zip", run, fileName: "contextforge-validation-run-" + run.finishedAt.replace(/[:.]/gu, "-") + ".zip" };
  }
  invalid();
}

const copy = {
  en: {
    title: "ContextForge validation run",
    heading: ["Run ID", "Started", "Finished", "Duration, ms", "Cancelled", "Total", "Passed", "Failed", "Without expectations", "Errors", "Skipped"],
    cases: "Cases",
    statuses: { passed: "Passed", failed: "Failed", observed: "No expectations", error: "Analysis error", skipped: "Skipped" },
    metrics: ["Selected files", "Authorized targets", "Warnings", "Blocking reasons", "Quality score"],
    checks: ["Check", "Passed", "Failed"],
    yes: "Yes", no: "No",
    archive: "The archive contains run metadata, case statuses, check outcomes and counts. Project paths, manifest content, source code and free-form diagnostics are excluded.",
    entries: ["report.txt — readable report", "results.json — structured run and summary", "diagnostics/*.json — case metrics and check outcomes"],
    template: ["Project validation suite", "Sequential read-only validation on one selected project.", "Replace with a real task and expectations", "Describe the coding task exactly as a user would enter it."],
  },
  ru: {
    title: "Прогон проверки ContextForge",
    heading: ["ID прогона", "Начало", "Окончание", "Длительность, мс", "Отменён", "Всего", "Пройдены", "Провалены", "Без ожиданий", "Ошибки", "Пропущены"],
    cases: "Кейсы",
    statuses: { passed: "Пройден", failed: "Провален", observed: "Без ожиданий", error: "Ошибка анализа", skipped: "Пропущен" },
    metrics: ["Выбрано файлов", "Разрешённых целей", "Предупреждений", "Блокирующих причин", "Оценка качества"],
    checks: ["Проверка", "Пройдена", "Провалена"],
    yes: "Да", no: "Нет",
    archive: "Архив содержит метаданные прогона, статусы кейсов, итоги проверок и количества. Пути проекта, содержимое манифеста, исходный код и свободный текст диагностики исключены.",
    entries: ["report.txt — отчёт для чтения", "results.json — структурированные результаты и сводка", "diagnostics/*.json — показатели кейсов и итоги проверок"],
    template: ["Набор проверок проекта", "Последовательная проверка одного выбранного проекта в режиме чтения.", "Замените пример реальной задачей и ожиданиями", "Опишите задачу так, как её сформулировал бы пользователь."],
  },
};
const json = value => JSON.stringify(value, null, 2) + "\n";

function manifestTemplate(language) {
  const [name, description, title, task] = copy[language].template;
  return json({ format: "contextforge.validation-manifest", version: 1, name, description,
    defaults: { taskType: "general", targetTool: "codex", acceptReview: true },
    tests: [{
      id: "CASE-01", title, task, disabled: true,
      expect: { interactionAction: "continue", qualityStatus: "ready",
        selectedPaths: ["path/from/the/selected/project.ts"], selectedPathsMode: "contains",
        excludedPaths: ["path/that/must/not/be/selected.ts"] },
    }],
  });
}

function validationArchive(run, language) {
  const c = copy[language];
  const s = run.summary;
  const values = [run.runId, run.startedAt, run.finishedAt, run.durationMs, run.cancelled ? c.yes : c.no,
    s.total, s.passed, s.failed, s.observed, s.errors, s.skipped];
  const resultLines = run.results.flatMap(item => {
    const metrics = item.actual ? [...countKeys, "qualityScore"].map((key, index) =>
      `${c.metrics[index]}: ${item.actual[key] ?? "—"}`) : [];
    const checks = item.checks.map(check => `${c.checks[0]} ${check.key} — ${c.checks[check.passed ? 1 : 2]}`);
    return ["", `${item.id} — ${c.statuses[item.status]}`, `${c.heading[3]}: ${item.durationMs}`, ...metrics, ...checks];
  });
  const entries = [
    { name: "report.txt", content: [c.title, "", ...c.heading.map((label, index) => `${label}: ${values[index]}`),
      "", c.cases, ...resultLines, "", c.archive, ""].join("\n") },
    { name: "results.json", content: json(run) },
    { name: "README.txt", content: [c.title, "", ...c.entries, "", c.archive, ""].join("\n") },
    ...run.results.map((item, index) => ({
      name: `diagnostics/${String(index + 1).padStart(2, "0")}-${item.id.replace(":", "-")}.json`, content: json(item),
    })),
  ];
  return buildStoredZipBytes(entries, new Date(run.finishedAt));
}

module.exports = { parseReportExport, manifestTemplate, validationArchive };
