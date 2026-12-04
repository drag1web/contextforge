const copy = {
  en: {
    title: "ContextForge Workspace Report",
    sections: ["Summary", "Next actions", "Projects needing attention", "Top readiness issues", "Agent targets", "Task categories", "Recent Task Packs"],
    summary: ["Exported", "Workspace status", "Projects", "Average readiness", "Need attention", "Ready projects", "Task Packs", "Top target", "Missing AGENTS.md", "AI-assisted Task Packs", "Task Packs with AI fallback", "Template Task Packs"],
    status: { empty: "No scan data", weak: "Weak context", attention: "Needs attention", stable: "Stable", ready: "Ready" },
    project: ["Project", "Readiness", "Main issues"],
    issues: ["Issue", "Projects", "Examples"],
    target: ["Target", "Task Packs"],
    type: ["Task type", "Task Packs"],
    pack: ["Title", "Project", "Target", "Mode", "Created"],
    modes: { assisted: "AI-assisted", fallback: "AI fallback", template: "Template" },
    activityScope: "Generation modes reflect metadata from saved Task Packs. They do not measure AI runs.",
    local: "Local",
    areas: { general: "General", ui: "UI / UX", backend: "Backend", fullstack: "Full stack", "local-review": "Local review", build: "Build", bugfix: "Bug fix", refactor: "Refactor", docs: "Documentation", tests: "Tests" },
    checks: { readme: "README", agents: "AI agent instructions", "build-script": "Build command", "dev-script": "Development command", "test-script": "Test command", "env-example": "Environment example", "typescript-config": "TypeScript configuration", tests: "Test structure", docs: "Documentation", ci: "CI workflow" },
    priority: (name, score) => `Review ${name} (readiness ${score}/100) first.`,
    address: (label, count) => `Review “${label}” (affected projects ${count}).`,
    emptyActions: "No priority actions in this snapshot.",
    projectDataUnavailable: "Project data unavailable",
    projectScope: (available, registered) => `Partial project data. Available with READ: ${available} of ${registered} registered projects.`,
    unknown: "Unknown",
  },
  ru: {
    title: "Отчёт рабочего пространства ContextForge",
    sections: ["Сводка", "Следующие действия", "Проекты, требующие внимания", "Частые проблемы готовности", "Целевые агенты", "Категории задач", "Недавние пакеты задач"],
    summary: ["Экспортировано", "Состояние рабочего пространства", "Проекты", "Средняя готовность", "Требуют внимания", "Готовые проекты", "Пакеты задач", "Основной агент", "Без AGENTS.md", "Пакеты с локальным ИИ", "Пакеты с резервной генерацией", "Пакеты по шаблону"],
    status: { empty: "Нет данных сканирования", weak: "Слабый контекст", attention: "Требует внимания", stable: "Стабильно", ready: "Готово" },
    project: ["Проект", "Готовность", "Основные проблемы"],
    issues: ["Проблема", "Проекты", "Примеры"],
    target: ["Агент", "Пакеты задач"],
    type: ["Тип задачи", "Пакеты задач"],
    pack: ["Название", "Проект", "Агент", "Режим", "Создан"],
    modes: { assisted: "С локальным ИИ", fallback: "Резервная генерация", template: "Шаблон" },
    activityScope: "Режимы генерации указаны по метаданным сохранённых пакетов задач. История запусков ИИ здесь не учитывается.",
    local: "Локальный",
    areas: { general: "Общая", ui: "UI / UX", backend: "Бэкенд", fullstack: "Полный стек", "local-review": "Локальная проверка", build: "Сборка", bugfix: "Исправление", refactor: "Рефакторинг", docs: "Документация", tests: "Тесты" },
    checks: { readme: "README", agents: "Инструкции для AI-агентов", "build-script": "Команда сборки", "dev-script": "Команда разработки", "test-script": "Команда тестирования", "env-example": "Пример окружения", "typescript-config": "Конфигурация TypeScript", tests: "Структура тестов", docs: "Документация", ci: "CI-процесс" },
    priority: (name, score) => `Сначала проверьте ${name} (готовность ${score}/100).`,
    address: (label, count) => `Проверьте «${label}» (затронуто проектов: ${count}).`,
    emptyActions: "Приоритетных действий по этому снимку нет.",
    projectDataUnavailable: "Данные проектов недоступны",
    projectScope: (available, registered) => `Неполные данные проектов. Доступно по READ: ${available} из ${registered} зарегистрированных проектов.`,
    unknown: "Неизвестно",
  },
};
const agents = { codex: "Codex", cursor: "Cursor", claude: "Claude Code", gemini: "Gemini", generic: "Generic" };
const line = value => String(value ?? "—").replace(/[\p{Cc}\p{Cf}]/gu, " ");
const markdown = value => line(value).replace(/[\\`*_{}\[\]<>|]/gu, "\\$&");
const list = (values, format) => values.length ? values.map(value => "- " + format(value)).join("\n") : "—";

function table(headers, rows, isMarkdown) {
  if (!rows.length) return "—";
  if (!isMarkdown) return list(rows.map(row => row.map(line).join(" · ")), line);
  const row = cells => "| " + cells.map(markdown).join(" | ") + " |";
  return [row(headers), row(headers.map(() => "---")), ...rows.map(row)].join("\n");
}

async function workspaceReport(projects, packs, format, language, date = new Date(), registeredTotal = projects.length) {
  const { summarizeWorkspaceReport, reportReadinessBand, reportPackMode, reportCategory } =
    await import("../../../packages/shared/src/workspaceReporting.mjs");
  const c = copy[language];
  const projectScope = projects.length < registeredTotal ? c.projectScope(projects.length, registeredTotal) : null;
  const projectDataAvailable = !projectScope || projects.length > 0;
  const stats = summarizeWorkspaceReport(projects, packs);
  const targetName = key => Object.hasOwn(agents, key) ? agents[key] : key === "local" ? c.local : key === "unknown" ? c.unknown : key;
  const taskName = key => Object.hasOwn(c.areas, key) ? c.areas[key] : key === "unknown" ? c.unknown : key;
  const issueName = ({ key, label }) => Object.hasOwn(c.checks, key) ? c.checks[key] : label;
  const { averageReadiness, attentionProjects, topIssues, priorityProject } = stats;
  const actions = [
    ...(priorityProject ? [c.priority(priorityProject.name, priorityProject.readinessScore)] : []),
    ...topIssues.slice(0, 3).map(issue => c.address(issueName(issue), issue.count)),
  ];
  const values = [date.toISOString(), projectDataAvailable ? c.status[reportReadinessBand(averageReadiness)] : c.projectDataUnavailable,
    projectDataAvailable ? projects.length : null, averageReadiness, projectDataAvailable ? attentionProjects.length : null,
    projectDataAvailable ? stats.readinessCounts.ready : null, packs.length,
    stats.targets[0] ? targetName(stats.targets[0].key) : null, projectDataAvailable ? stats.missingAgentsCount : null,
    stats.modeCounts.assisted, stats.modeCounts.fallback, stats.modeCounts.template];
  const packRows = stats.recentTaskPacks.map(pack => [
    pack.title, pack.projectName, targetName(reportCategory(pack.targetTool)), c.modes[reportPackMode(pack)],
    Number.isFinite(Date.parse(pack.createdAt)) ? new Date(pack.createdAt).toISOString() : "—",
  ]);
  const md = format === "md";
  const summary = c.summary.map((label, index) => md
    ? `- **${label}:** ${markdown(values[index])}`
    : `${label}: ${line(values[index])}`).join("\n");
  const contents = [
    summary + "\n\n" + c.activityScope,
    actions.length ? list(actions, md ? markdown : line) : projectDataAvailable ? c.emptyActions : c.projectDataUnavailable,
    table(c.project, attentionProjects.slice(0, 8).map(p => [p.name, p.readinessScore + "/100", stats.projectIssues.get(p.id).slice(0, 2).map(issueName).join(" · ")]), md),
    table(c.issues, topIssues.map(issue => [issueName(issue), issue.count, issue.projects.slice(0, 5).join(", ")]), md),
    table(c.target, stats.targets.map(target => [targetName(target.key), target.count]), md),
    table(c.type, stats.taskTypes.map(type => [taskName(type.key), type.count]), md),
    table(c.pack, packRows, md),
  ];
  const sections = c.sections.map((title, index) => `${md ? "## " : ""}${title}\n\n${contents[index]}`);
  return [`${md ? "# " : ""}${c.title}`, ...(projectScope ? [projectScope] : []), ...sections, ""].join("\n\n");
}

module.exports = { workspaceReport };
