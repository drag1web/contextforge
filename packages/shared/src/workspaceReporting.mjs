export function reportReadinessBand(score) {
  if (score === null) return "empty";
  if (score >= 80) return "ready";
  if (score >= 60) return "stable";
  if (score >= 40) return "attention";
  return "weak";
}

export function reportPackMode(pack) {
  if (pack.generationUsedFallback) return "fallback";
  return pack.generationMode === "ollama" ? "assisted" : "template";
}

export function reportProjectIssues(project) {
  const issues = new Map();
  for (const check of project.readinessReport?.checks ?? []) {
    if (check.passed !== false) continue;
    const key = check.key?.trim().toLowerCase();
    if (key && !issues.has(key)) issues.set(key, { key, label: check.label?.trim() || key });
  }
  return [...issues.values()];
}

export function reportCategory(value) {
  return value?.trim().toLowerCase() || "unknown";
}

const byFrequency = (a, b) => b.count - a.count || a.key.localeCompare(b.key, "en");

function countCategories(values) {
  const counts = new Map();
  for (const key of values) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts].map(([key, count]) => ({ key, count })).sort(byFrequency);
}

export function summarizeWorkspaceReport(projects, taskPacks) {
  const inReadinessOrder = [...projects].sort((a, b) =>
    a.readinessScore - b.readinessScore || a.name.localeCompare(b.name, "en") || a.id - b.id);
  const readinessCounts = { weak: 0, attention: 0, stable: 0, ready: 0 };
  const projectIssues = new Map();
  const issues = new Map();
  let totalReadiness = 0;
  for (const project of inReadinessOrder) {
    totalReadiness += project.readinessScore;
    readinessCounts[reportReadinessBand(project.readinessScore)]++;
    const failures = reportProjectIssues(project);
    projectIssues.set(project.id, failures);
    for (const failure of failures) {
      if (!issues.has(failure.key)) issues.set(failure.key, { ...failure, projects: [] });
      issues.get(failure.key).projects.push(project.name);
    }
  }
  const attentionProjects = inReadinessOrder.filter(project => project.readinessScore < 50);
  const modeCounts = { assisted: 0, fallback: 0, template: 0 };
  for (const pack of taskPacks) modeCounts[reportPackMode(pack)]++;
  return {
    averageReadiness: projects.length ? Math.round(totalReadiness / projects.length) : null,
    readinessCounts,
    inReadinessOrder,
    attentionProjects,
    priorityProject: attentionProjects.find(project => projectIssues.get(project.id).length > 0),
    projectIssues,
    topIssues: [...issues.values()].map(issue => ({ ...issue, count: issue.projects.length })).sort(byFrequency).slice(0, 7),
    missingAgentsCount: issues.get("agents")?.projects.length ?? 0,
    topStack: countCategories(projects.flatMap(project => [...new Set(project.detectedStack ?? [])]))[0]?.key,
    targets: countCategories(taskPacks.map(pack => reportCategory(pack.targetTool))).slice(0, 5),
    taskTypes: countCategories(taskPacks.map(pack => reportCategory(pack.taskType))).slice(0, 5),
    modeCounts,
    recentTaskPacks: [...taskPacks].sort((a, b) =>
      (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0) || b.id - a.id).slice(0, 6),
  };
}
