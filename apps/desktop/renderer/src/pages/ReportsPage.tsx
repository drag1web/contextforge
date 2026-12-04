import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Activity,
  AlertTriangle,
  Archive,
  ArrowUpRight,
  BarChart3,
  Bot,
  CheckCircle2,
  CircleDot,
  Clock3,
  Download,
  FileText,
  FileWarning,
  FolderOpen,
  Gauge,
  Layers3,
  ListChecks,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TestTube2,
  WandSparkles,
} from "lucide-react";

import {
  reportCategory,
  reportPackMode,
  reportProjectIssues,
  reportReadinessBand,
  summarizeWorkspaceReport,
} from "../../../../../packages/shared/src/workspaceReporting.mjs";
import type { Project, TaskPack } from "../types";
import type { WorkspaceDataStatus } from "../types/workspaceData";
import type { TaskPackWorkflowProjection } from "../utils/taskPackWorkflowIndex";
import { TaskPackWorkflowProjectionBadges } from "../components/taskPacks/TaskPackWorkflowProjectionBadges";
import { AiToolLogo } from "../components/ai/AiToolLogo";
import { getAiToolLabel } from "../components/ai/aiToolOptions";
import { WorkspacePageHeader } from "../components/layout/WorkspacePageHeader";
import { ValidationLab } from "../components/reports/ValidationLab";
import { Button } from "../components/ui/Button";
import { HorizontalSlidingSelector } from "../components/ui/SlidingSelectors";
import {
  reportsExportErrorKey,
  saveReportsExport,
  type WorkspaceReportExportFormat,
} from "../utils/reportsExport";

interface ReportsPageProps {
  projects: Project[];
  taskPacks: TaskPack[];
  projectsStatus: WorkspaceDataStatus;
  taskPacksStatus: WorkspaceDataStatus;
  unavailableProjects: number;
  onRetryProjects: () => void;
  onRetryTaskPacks: () => void;
  workflowProjection: TaskPackWorkflowProjection;
  onOpenProjects: () => void;
  onOpenProjectDetails: (projectId: number) => void;
  onOpenTaskPacks: () => void;
  onOpenTaskPack: (taskPack: TaskPack) => void;
  onPresenceActivityChange?: (activity: "reports" | "validation_lab") => void;
  onValidationRunStateChange?: (running: boolean) => void;
}

type ReportsTab = "overview" | "readiness" | "activity" | "validation";
type ProjectLens = "all" | "attention" | "ready";
const noProjects: Project[] = [];
const noTaskPacks: TaskPack[] = [];

type CountSignal = {
  key: string;
  label: string;
  count: number;
  projects?: string[];
};

const CONTENT_TRANSITION = {
  duration: 0.22,
  ease: [0.16, 1, 0.3, 1],
} as const;

function getScoreWidth(score: number | null) {
  if (score === null) {
    return "4%";
  }

  return `${Math.max(4, Math.min(100, score))}%`;
}

function getScoreFillClass(score: number | null) {
  if (score !== null && score >= 80) {
    return "bg-emerald-400";
  }

  if (score !== null && score < 50) {
    return "bg-neutral-500";
  }

  return "bg-white";
}

function formatDate(value: string, locale: string) {
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function getTaskPackProjectName(taskPack: TaskPack, t: TFunction) {
  return (
    taskPack.projectName ??
    t("reportsWorkspace.activity.unknownProject", {
      id: taskPack.projectId,
    })
  );
}

function getTaskTypeLabel(value: string, t: TFunction) {
  return t(`reportsWorkspace.taskTypes.${value}`, { defaultValue: value });
}

function getTargetLabel(value: string, t: TFunction) {
  return value === "unknown" || value === "local"
    ? t(`reportsWorkspace.activity.targets.${value}`)
    : getAiToolLabel(value);
}

function getIssueLabel(issue: { key: string; label: string }, t: TFunction) {
  return t(`reportsWorkspace.issueLabels.${issue.key}`, { defaultValue: issue.label });
}

function ScoreTrack({ score }: { score: number | null }) {
  return (
    <div className="rounded-full border border-white/10 bg-black p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.055)]">
      <div className="h-2 overflow-hidden rounded-full bg-white/[0.075]">
        <motion.div
          className={["h-full rounded-full", getScoreFillClass(score)].join(" ")}
          initial={false}
          animate={{ width: getScoreWidth(score) }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        />
      </div>
    </div>
  );
}

function SectionHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
          {eyebrow}
        </p>
        <h3 className="mt-1 text-base font-semibold text-white">{title}</h3>
        {description ? (
          <p className="mt-1 max-w-2xl text-sm leading-6 text-neutral-500">
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

function CompactMetric({
  icon,
  label,
  value,
  caption,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  caption: string;
}) {
  return (
    <div className="rounded-2xl border border-neutral-900 bg-black/35 p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="cf-tech-label truncate text-[10px] uppercase text-neutral-600">
            {label}
          </p>
          <p className="cf-display-font mt-2 text-2xl font-semibold leading-none text-white">
            {value}
          </p>
          <p className="mt-2 line-clamp-2 text-xs leading-5 text-neutral-600">
            {caption}
          </p>
        </div>
        <span className="grid size-9 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-400">
          {icon}
        </span>
      </div>
    </div>
  );
}

function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-[1.35rem] border border-dashed border-white/10 bg-black/25 p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-400">
          {icon}
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-white">{title}</h3>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-neutral-500">
            {description}
          </p>
          {action ? <div className="mt-4">{action}</div> : null}
        </div>
      </div>
    </div>
  );
}

function ReportSourceNotice({ message, loading, action }: { message: string; loading?: boolean; action?: ReactNode }) {
  return (
    <div role={loading ? "status" : "alert"} className="cf-card flex flex-wrap items-center justify-between gap-3 p-4">
      <p className="flex items-center gap-2 text-sm text-neutral-300">
        {loading ? <LoaderCircle size={16} className="shrink-0 animate-spin motion-reduce:animate-none" /> :
          <AlertTriangle size={16} className="shrink-0 text-amber-200" />}
        {message}
      </p>
      {action}
    </div>
  );
}

function CountBar({
  signal,
  max,
  icon,
  compact = false,
}: {
  signal: CountSignal;
  max: number;
  icon?: ReactNode;
  compact?: boolean;
}) {
  const width = `${Math.max(
    5,
    Math.min(100, (signal.count / Math.max(1, max)) * 100),
  )}%`;

  return (
    <div
      className={[
        "rounded-2xl border border-neutral-900 bg-black/35",
        compact ? "p-3.5" : "p-4",
      ].join(" ")}
    >
      <div
        className={[
          "flex items-start justify-between gap-4",
          compact ? "mb-2" : "mb-3",
        ].join(" ")}
      >
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            {icon ? (
              <span className="shrink-0 text-neutral-500">{icon}</span>
            ) : null}
            <p className="truncate text-sm font-semibold text-white">
              {signal.label}
            </p>
          </div>
          {signal.projects ? (
            <p className="mt-1 line-clamp-1 text-xs text-neutral-600">
              {signal.projects.slice(0, 4).join(", ")}
            </p>
          ) : null}
        </div>
        <span
          className={[
            "cf-display-font shrink-0 font-semibold text-white",
            compact ? "text-lg" : "text-xl",
          ].join(" ")}
        >
          {signal.count}
        </span>
      </div>
      <div
        className={[
          "overflow-hidden rounded-full bg-white/[0.075]",
          compact ? "h-1" : "h-1.5",
        ].join(" ")}
      >
        <motion.div
          className="h-full rounded-full bg-white"
          initial={false}
          animate={{ width }}
          transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
        />
      </div>
    </div>
  );
}

function DistributionBand({
  label,
  caption,
  count,
  width,
  ready,
}: {
  label: string;
  caption: string;
  count: number;
  width: string;
  ready: boolean;
}) {
  return (
    <div className="rounded-2xl border border-neutral-900 bg-black/35 p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-white">{label}</p>
          <p className="mt-0.5 text-xs text-neutral-600">{caption}</p>
        </div>
        <span className="cf-display-font text-xl font-semibold text-white">
          {count}
        </span>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/[0.075]">
        <motion.div
          className={[
            "h-full rounded-full",
            ready ? "bg-emerald-400" : "bg-white",
          ].join(" ")}
          initial={false}
          animate={{ width }}
          transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
        />
      </div>
    </div>
  );
}

function ProjectReportCard({
  project,
  onOpen,
  t,
}: {
  project: Project;
  onOpen: () => void;
  t: TFunction;
}) {
  const issuePreview = reportProjectIssues(project)
    .slice(0, 2)
    .map((issue) => getIssueLabel(issue, t))
    .join(" · ");

  return (
    <motion.button
      type="button"
      onClick={onOpen}
      initial={{ opacity: 0, y: 7 }}
      animate={{ opacity: 1, y: 0 }}
      transition={CONTENT_TRANSITION}
      className="group w-full rounded-[1.35rem] border border-neutral-900 bg-black/35 p-4 text-left transition hover:border-white/20 hover:bg-white/[0.03]"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <p className="truncate text-sm font-semibold text-white">
              {project.name}
            </p>
            <ArrowUpRight
              size={13}
              className="shrink-0 text-neutral-700 transition group-hover:text-neutral-300"
            />
          </div>
          <p
            className="mt-1 truncate text-xs text-neutral-600"
            title={project.localPath}
          >
            {project.localPath}
          </p>
        </div>
        <span className="cf-display-font shrink-0 text-2xl font-semibold text-white">
          {project.readinessScore}
        </span>
      </div>
      <div className="mt-3">
        <ScoreTrack score={project.readinessScore} />
      </div>
      <p className="mt-3 line-clamp-2 text-sm leading-6 text-neutral-500">
        {issuePreview || t("reportsWorkspace.readiness.noIssue")}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {project.detectedStack.slice(0, 3).map((item) => (
          <span
            key={item}
            className="rounded-full border border-neutral-900 bg-black/45 px-2.5 py-1 text-[11px] text-neutral-500"
          >
            {item}
          </span>
        ))}
      </div>
    </motion.button>
  );
}

function TaskPackActivityItem({
  taskPack,
  workflowProjection,
  onOpen,
  locale,
  t,
}: {
  taskPack: TaskPack;
  workflowProjection: TaskPackWorkflowProjection;
  onOpen: (taskPack: TaskPack) => void;
  locale: string;
  t: TFunction;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(taskPack)}
      className="group w-full rounded-[1.35rem] border border-neutral-900 bg-black/35 p-4 text-left transition hover:border-white/20 hover:bg-white/[0.03]"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p
            className="line-clamp-2 min-h-[2.5rem] text-sm font-semibold leading-5 text-white"
            title={taskPack.title}
          >
            {taskPack.title}
          </p>
          <p
            className="mt-1 truncate text-xs text-neutral-600"
            title={`${getTaskPackProjectName(taskPack, t)} · ${formatDate(taskPack.createdAt, locale)}`}
          >
            {getTaskPackProjectName(taskPack, t)} · {formatDate(taskPack.createdAt, locale)}
          </p>
        </div>
        <ArrowUpRight
          size={14}
          className="shrink-0 text-neutral-700 transition group-hover:text-neutral-300"
        />
      </div>
      <div className="mt-2">
        <TaskPackWorkflowProjectionBadges taskPack={taskPack} projection={workflowProjection} />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-neutral-900 bg-black/45 px-2.5 py-1 text-[11px] text-neutral-500">
          <AiToolLogo tool={taskPack.targetTool} size="sm" />
          {getTargetLabel(reportCategory(taskPack.targetTool), t)}
        </span>
        <span className="rounded-full border border-neutral-900 bg-black/45 px-2.5 py-1 text-[11px] text-neutral-500">
          {getTaskTypeLabel(taskPack.taskType, t)}
        </span>
        <span className="rounded-full border border-neutral-900 bg-black/45 px-2.5 py-1 text-[11px] text-neutral-500">
          {t(`reportsWorkspace.taskPackMode.${reportPackMode(taskPack)}`)}
        </span>
      </div>
    </button>
  );
}

export function ReportsPage({
  projects: loadedProjects,
  taskPacks: loadedTaskPacks,
  projectsStatus,
  taskPacksStatus,
  unavailableProjects,
  onRetryProjects,
  onRetryTaskPacks,
  workflowProjection,
  onOpenProjects,
  onOpenProjectDetails,
  onOpenTaskPacks,
  onOpenTaskPack,
  onPresenceActivityChange,
  onValidationRunStateChange,
}: ReportsPageProps) {
  const { t, i18n } = useTranslation();
  const [activeTab, setActiveTab] = useState<ReportsTab>("overview");
  const [openedValidation, setOpenedValidation] = useState(false);

  useEffect(() => {
    onPresenceActivityChange?.(
      activeTab === "validation" ? "validation_lab" : "reports",
    );

    return () => {
      onPresenceActivityChange?.("reports");
    };
  }, [activeTab, onPresenceActivityChange]);
  const [projectLens, setProjectLens] = useState<ProjectLens>("all");
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<{ kind: "saved" | "cancelled" | "error"; message: string } | null>(null);

  useEffect(() => {
    if (!exportNotice) return;
    const timer = window.setTimeout(() => setExportNotice(null), 4200);
    return () => window.clearTimeout(timer);
  }, [exportNotice]);

  const locale = i18n.resolvedLanguage === "ru" ? "ru-RU" : "en-US";
  const projectReadLimited = projectsStatus === "ready" && unavailableProjects > 0;
  const projectDataAvailable = projectsStatus === "ready" && (!projectReadLimited || loadedProjects.length > 0);
  const packDataAvailable = taskPacksStatus === "ready";
  const projects = projectDataAvailable ? loadedProjects : noProjects;
  const taskPacks = packDataAvailable ? loadedTaskPacks : noTaskPacks;

  const exportDataReady = projectsStatus === "ready" && packDataAvailable;
  const canExport = exportDataReady && !exporting;
  const exportDescription = t(exportDataReady ? "reportsWorkspace.export.description" : "reportsWorkspace.export.blockedByData");
  const unknownValue = t("reportsWorkspace.data.unknownValue");
  const projectNotice = projectsStatus === "ready" ? (
    projectReadLimited ? t("reportsWorkspace.data.projects.readLimited", {
      count: loadedProjects.length,
      unavailable: unavailableProjects,
    }) : null
  ) : t(`reportsWorkspace.data.projects.${projectsStatus}`);
  const unavailableData = <p className="mt-4 text-sm text-neutral-500">{unknownValue}</p>;
  const stats = useMemo(() => summarizeWorkspaceReport(projects, taskPacks), [projects, taskPacks]);
  const { averageReadiness, attentionProjects, missingAgentsCount, recentTaskPacks, priorityProject } = stats;
  const { assisted: assistedCount, fallback: fallbackCount, template: templateCount } = stats.modeCounts;
  const topIssues = stats.topIssues.map((issue) => ({ ...issue, label: getIssueLabel(issue, t) }));
  const recommendedActions = [
    ...(priorityProject ? [t("reportsWorkspace.actions.lowest", {
      name: priorityProject.name, score: priorityProject.readinessScore,
    })] : []),
    ...topIssues.slice(0, 3).map((issue) => t("reportsWorkspace.actions.issue", {
      label: issue.label, count: issue.count,
    })),
  ];
  const filteredProjects = projectLens === "attention"
    ? attentionProjects.slice(0, 8)
    : projectLens === "ready"
      ? stats.inReadinessOrder.filter((project) => reportReadinessBand(project.readinessScore) === "ready").reverse().slice(0, 8)
      : stats.inReadinessOrder.slice(0, 10);

  const buckets = [
    { label: "0–39", caption: t("reportsWorkspace.readiness.bandWeak"), count: stats.readinessCounts.weak, ready: false },
    { label: "40–59", caption: t("reportsWorkspace.readiness.bandAttention"), count: stats.readinessCounts.attention, ready: false },
    { label: "60–79", caption: t("reportsWorkspace.readiness.bandStable"), count: stats.readinessCounts.stable, ready: false },
    { label: "80–100", caption: t("reportsWorkspace.readiness.bandReady"), count: stats.readinessCounts.ready, ready: true },
  ];
  const maxBucketCount = Math.max(1, ...buckets.map((bucket) => bucket.count));
  const targetSignals = stats.targets.map((signal) => ({ ...signal, label: getTargetLabel(signal.key, t) }));
  const taskTypeSignals = stats.taskTypes.map((signal) => ({ ...signal, label: getTaskTypeLabel(signal.key, t) }));

  const tabs = [
    {
      id: "overview" as const,
      label: t("reportsWorkspace.tabs.overview"),
      caption: t("reportsWorkspace.tabs.overviewCaption"),
      icon: <BarChart3 size={15} />,
    },
    {
      id: "readiness" as const,
      label: t("reportsWorkspace.tabs.readiness"),
      caption: t("reportsWorkspace.tabs.readinessCaption"),
      icon: <Gauge size={15} />,
    },
    {
      id: "activity" as const,
      label: t("reportsWorkspace.tabs.activity"),
      caption: t("reportsWorkspace.tabs.activityCaption"),
      icon: <Activity size={15} />,
    },
    {
      id: "validation" as const,
      label: t("reportsWorkspace.tabs.validation"),
      caption: t("reportsWorkspace.tabs.validationCaption"),
      icon: <TestTube2 size={15} />,
    },
  ];

  const lensOptions = [
    {
      id: "all" as const,
      label: t("reportsWorkspace.readiness.lensAll"),
      caption: t("reportsWorkspace.readiness.lensAllCaption"),
    },
    {
      id: "attention" as const,
      label: t("reportsWorkspace.readiness.lensAttention"),
      caption: t("reportsWorkspace.readiness.lensAttentionCaption"),
    },
    {
      id: "ready" as const,
      label: t("reportsWorkspace.readiness.lensReady"),
      caption: t("reportsWorkspace.readiness.lensReadyCaption"),
    },
  ];

  async function handleExportReport(format: WorkspaceReportExportFormat) {
    if (!canExport) return;
    setExporting(true);
    setExportNotice(null);
    try {
      const saved = await saveReportsExport({ kind: "workspace", format }, i18n.resolvedLanguage);
      setExportNotice(saved
        ? { kind: "saved", message: t("reportsWorkspace.export.completed", { fileName: saved.fileName }) }
        : { kind: "cancelled", message: t("reportsWorkspace.export.cancelled") });
    } catch (error) {
      setExportNotice({ kind: "error", message: t(`reportsWorkspace.export.${reportsExportErrorKey(error)}`) });
    } finally {
      setExporting(false);
    }
  }

  const summaryAside = (
    <div className="grid w-full grid-cols-3 overflow-hidden rounded-2xl border border-neutral-900 bg-black/35 xl:min-w-[350px]">
      <div className="border-r border-neutral-900 px-4 py-3">
        <p className="cf-tech-label text-[9px] uppercase text-neutral-700">
          {t("reportsWorkspace.summary.projects")}
        </p>
        <p className="mt-1 text-sm font-semibold text-white">{projectDataAvailable ? projects.length : "—"}</p>
      </div>
      <div className="border-r border-neutral-900 px-4 py-3">
        <p className="cf-tech-label text-[9px] uppercase text-neutral-700">
          {t("reportsWorkspace.summary.readiness")}
        </p>
        <p className="mt-1 text-sm font-semibold text-white">
          {averageReadiness ?? "—"}
        </p>
      </div>
      <div className="px-4 py-3">
        <p className="cf-tech-label text-[9px] uppercase text-neutral-700">
          {t("reportsWorkspace.summary.taskPacks")}
        </p>
        <p className="mt-1 text-sm font-semibold text-white">
          {packDataAvailable ? taskPacks.length : "—"}
        </p>
      </div>
    </div>
  );

  return (
    <section className="space-y-4">
      <WorkspacePageHeader
        icon={<BarChart3 size={18} />}
        eyebrow={t("reportsWorkspace.eyebrow")}
        title={t("reportsWorkspace.title")}
        description={t("reportsWorkspace.description")}
        aside={summaryAside}
      />

      {projectNotice && (
        <ReportSourceNotice
          message={projectNotice}
          loading={projectsStatus === "loading"}
          action={projectReadLimited ? (
            <Button variant="secondary" onClick={onOpenProjects}>
              <FolderOpen size={15} />{t("reportsWorkspace.data.projects.restore")}
            </Button>
          ) : projectsStatus !== "loading" && (
            <Button variant="secondary" onClick={onRetryProjects}>
              <RefreshCw size={15} />{t("reportsWorkspace.data.projects.retry")}
            </Button>
          )}
        />
      )}
      {!packDataAvailable && (
        <ReportSourceNotice
          message={t(`reportsWorkspace.data.taskPacks.${taskPacksStatus}`)}
          loading={taskPacksStatus === "loading"}
          action={taskPacksStatus !== "loading" && (
            <Button variant="secondary" onClick={onRetryTaskPacks}>
              <RefreshCw size={15} />{t("reportsWorkspace.data.taskPacks.retry")}
            </Button>
          )}
        />
      )}

      <HorizontalSlidingSelector
        items={tabs}
        activeIndex={tabs.findIndex((tab) => tab.id === activeTab)}
        getItemKey={(tab) => tab.id}
        onSelect={(tab) => {
          setActiveTab(tab.id);
          if (tab.id === "validation") setOpenedValidation(true);
        }}
        ariaLabel={t("reportsWorkspace.tabs.ariaLabel")}
        itemClassName="h-[58px] px-3"
        renderItem={(tab, isActive) => (
          <span className="flex h-full min-w-0 items-center justify-center gap-2.5">
            <span className={isActive ? "text-black" : "text-neutral-600"}>
              {tab.icon}
            </span>
            <span className="min-w-0 text-left">
              <span className="block truncate text-xs font-semibold">
                {tab.label}
              </span>
              <span
                className={[
                  "mt-0.5 block truncate text-[10px]",
                  isActive ? "text-black/50" : "text-neutral-700",
                ].join(" ")}
              >
                {tab.caption}
              </span>
            </span>
          </span>
        )}
      />

      <div hidden={activeTab === "validation"}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={activeTab}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -5 }}
          transition={CONTENT_TRANSITION}
        >
          {activeTab === "overview" ? (
            <div className="space-y-4">
              <div className="grid gap-4 xl:grid-cols-[minmax(0,1.12fr)_minmax(380px,0.88fr)]">
                <article className="cf-card p-5">
                  <SectionHeading
                    eyebrow={t("reportsWorkspace.overview.healthEyebrow")}
                    title={t("reportsWorkspace.overview.healthTitle")}
                    description={t("reportsWorkspace.overview.healthDescription")}
                    action={(
                      <span className="rounded-full border border-neutral-800 bg-black/40 px-3 py-1.5 text-xs text-neutral-400">
                        {projectDataAvailable ? t(
                          `reportsWorkspace.readiness.labels.${reportReadinessBand(averageReadiness)}`,
                        ) : unknownValue}
                      </span>
                    )}
                  />

                  <div className="mt-5 flex flex-wrap items-end justify-between gap-4 rounded-[1.4rem] border border-neutral-900 bg-black/35 p-5">
                    <div>
                      <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                        {t("reportsWorkspace.overview.average")}
                      </p>
                      <p className="cf-display-font mt-2 text-5xl font-semibold leading-none text-white">
                        {averageReadiness ?? "—"}
                        {projectDataAvailable && <span className="ml-1 text-lg text-neutral-700">/100</span>}
                      </p>
                    </div>
                    {projectDataAvailable && <div className="min-w-[260px] flex-1">
                      <ScoreTrack score={averageReadiness} />
                      <p className="mt-2 text-right text-xs text-neutral-600">
                        {t("reportsWorkspace.overview.scoreCaption")}
                      </p>
                    </div>}
                  </div>

                  <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <CompactMetric
                      icon={<FolderOpen size={16} />}
                      label={t("reportsWorkspace.metrics.projects")}
                      value={projectDataAvailable ? projects.length : "—"}
                      caption={t("reportsWorkspace.metrics.projectsCaption")}
                    />
                    <CompactMetric
                      icon={<AlertTriangle size={16} />}
                      label={t("reportsWorkspace.metrics.attention")}
                      value={projectDataAvailable ? attentionProjects.length : "—"}
                      caption={t("reportsWorkspace.metrics.attentionCaption")}
                    />
                    <CompactMetric
                      icon={<Archive size={16} />}
                      label={t("reportsWorkspace.metrics.taskPacks")}
                      value={packDataAvailable ? taskPacks.length : "—"}
                      caption={t("reportsWorkspace.metrics.taskPacksCaption")}
                    />
                    <CompactMetric
                      icon={<FileWarning size={16} />}
                      label={t("reportsWorkspace.metrics.missingAgents")}
                      value={projectDataAvailable ? missingAgentsCount : "—"}
                      caption={t("reportsWorkspace.metrics.missingAgentsCaption")}
                    />
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button variant="primary" onClick={onOpenProjects}>
                      <FolderOpen size={15} />
                      {t("reportsWorkspace.actions.openProjects")}
                    </Button>
                    <Button variant="secondary" onClick={onOpenTaskPacks}>
                      <Archive size={15} />
                      {t("reportsWorkspace.actions.openTaskPacks")}
                    </Button>
                  </div>
                </article>

                <article className="cf-card p-5">
                  <SectionHeading
                    eyebrow={t("reportsWorkspace.overview.actionsEyebrow")}
                    title={t("reportsWorkspace.overview.actionsTitle")}
                    description={t("reportsWorkspace.overview.actionsDescription")}
                    action={<Sparkles size={17} className="text-neutral-500" />}
                  />
                  {!projectDataAvailable ? unavailableData : recommendedActions.length === 0 ? (
                    <p className="mt-4 text-sm text-neutral-500">
                      {t("reportsWorkspace.actions.none")}
                    </p>
                  ) : <div className="mt-5 space-y-2.5">
                    {recommendedActions.map((action, index) => (
                      <div
                        key={`${action}-${index}`}
                        className="flex gap-3 rounded-2xl border border-neutral-900 bg-black/35 p-4"
                      >
                        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-white text-xs font-semibold text-black">
                          {index + 1}
                        </span>
                        <p className="text-sm leading-6 text-neutral-400">
                          {action}
                        </p>
                      </div>
                    ))}
                  </div>}
                </article>
              </div>

              <div className="grid gap-4 xl:grid-cols-[minmax(0,1.08fr)_minmax(360px,0.92fr)]">
                <article className="cf-card p-5">
                  <SectionHeading
                    eyebrow={t("reportsWorkspace.readiness.distributionEyebrow")}
                    title={t("reportsWorkspace.readiness.distributionTitle")}
                    description={t("reportsWorkspace.readiness.distributionDescription")}
                  />
                  {projectDataAvailable ? <div className="mt-5 grid gap-3 sm:grid-cols-2">
                    {buckets.map((bucket) => (
                      <DistributionBand
                        key={bucket.label}
                        label={bucket.label}
                        caption={bucket.caption}
                        count={bucket.count}
                        ready={bucket.ready}
                        width={`${Math.max(
                          bucket.count === 0 ? 0 : 5,
                          (bucket.count / maxBucketCount) * 100,
                        )}%`}
                      />
                    ))}
                  </div> : unavailableData}
                </article>

                <article className="cf-card p-5">
                  <SectionHeading
                    eyebrow={t("reportsWorkspace.overview.signalsEyebrow")}
                    title={t("reportsWorkspace.overview.signalsTitle")}
                    description={t("reportsWorkspace.overview.signalsDescription")}
                  />
                  <div className="mt-5 grid gap-2.5">
                    <div className="flex items-center justify-between gap-4 rounded-2xl border border-neutral-900 bg-black/35 px-4 py-3">
                      <span className="text-sm text-neutral-500">
                        {t("reportsWorkspace.overview.topStack")}
                      </span>
                      <span className="font-medium text-white">{stats.topStack ?? "—"}</span>
                    </div>
                    <div className="flex items-center justify-between gap-4 rounded-2xl border border-neutral-900 bg-black/35 px-4 py-3">
                      <span className="text-sm text-neutral-500">
                        {t("reportsWorkspace.overview.topTarget")}
                      </span>
                      <span className="font-medium text-white">
                        {targetSignals[0]?.label ?? "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4 rounded-2xl border border-neutral-900 bg-black/35 px-4 py-3">
                      <span className="text-sm text-neutral-500">
                        {t("reportsWorkspace.overview.aiAssistedPacks")}
                      </span>
                      <span className="font-medium text-white">
                        {packDataAvailable ? assistedCount : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4 rounded-2xl border border-neutral-900 bg-black/35 px-4 py-3">
                      <span className="text-sm text-neutral-500">
                        {t("reportsWorkspace.overview.fallbackPacks")}
                      </span>
                      <span className="font-medium text-white">
                        {packDataAvailable ? fallbackCount : "—"}
                      </span>
                    </div>
                  </div>
                </article>
              </div>

              <article className="cf-card p-5">
                <SectionHeading
                  eyebrow={t("reportsWorkspace.activity.recentEyebrow")}
                  title={t("reportsWorkspace.activity.recentTitle")}
                  description={t("reportsWorkspace.activity.recentDescription")}
                  action={(
                    <Button variant="secondary" onClick={onOpenTaskPacks}>
                      <Archive size={15} />
                      {t("reportsWorkspace.activity.openArchive")}
                    </Button>
                  )}
                />
                {!packDataAvailable ? unavailableData : recentTaskPacks.length === 0 ? (
                  <div className="mt-5">
                    <EmptyState
                      icon={<WandSparkles size={18} />}
                      title={t("reportsWorkspace.activity.emptyTitle")}
                      description={t("reportsWorkspace.activity.emptyDescription")}
                    />
                  </div>
                ) : (
                  <div className="mt-5 grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
                    {recentTaskPacks.slice(0, 3).map((taskPack) => (
                      <TaskPackActivityItem
                        key={taskPack.id}
                        taskPack={taskPack}
                        workflowProjection={workflowProjection}
                        onOpen={onOpenTaskPack}
                        locale={locale}
                        t={t}
                      />
                    ))}
                  </div>
                )}
              </article>

              <article className="cf-card p-5">
                <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-center">
                  <div className="flex items-start gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-400">
                      <Download size={17} />
                    </span>
                    <div>
                      <p className="text-sm font-semibold text-white">
                        {t("reportsWorkspace.export.title")}
                      </p>
                      <p className="mt-1 max-w-3xl text-sm leading-6 text-neutral-500">
                        {exportDescription}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      onClick={() => handleExportReport("md")}
                      disabled={!canExport}
                    >
                      <FileText size={14} />
                      {t("reportsWorkspace.export.markdown")}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => handleExportReport("txt")}
                      disabled={!canExport}
                    >
                      <Download size={14} />
                      {t("reportsWorkspace.export.text")}
                    </Button>
                  </div>
                </div>
              </article>
            </div>
          ) : null}

          {activeTab === "readiness" ? (
            <div className="space-y-4">
              <article className="cf-card p-5">
                <SectionHeading
                  eyebrow={t("reportsWorkspace.readiness.mapEyebrow")}
                  title={t("reportsWorkspace.readiness.mapTitle")}
                  description={t("reportsWorkspace.readiness.mapDescription")}
                  action={(
                    <Button variant="secondary" onClick={onOpenProjects}>
                      <FolderOpen size={15} />
                      {t("reportsWorkspace.actions.openProjects")}
                    </Button>
                  )}
                />
                <div className="mt-5 max-w-[650px]">
                  <HorizontalSlidingSelector
                    items={lensOptions}
                    activeIndex={lensOptions.findIndex(
                      (option) => option.id === projectLens,
                    )}
                    getItemKey={(option) => option.id}
                    onSelect={(option) => setProjectLens(option.id)}
                    ariaLabel={t("reportsWorkspace.readiness.lensAria")}
                    itemClassName="h-[52px] px-3"
                    renderItem={(option, isActive) => (
                      <span className="flex h-full flex-col items-start justify-center text-left">
                        <span className="block truncate text-xs font-semibold">
                          {option.label}
                        </span>
                        <span
                          className={[
                            "mt-0.5 block truncate text-[10px]",
                            isActive ? "text-black/50" : "text-neutral-700",
                          ].join(" ")}
                        >
                          {option.caption}
                        </span>
                      </span>
                    )}
                  />
                </div>

                {!projectDataAvailable ? unavailableData : projects.length === 0 ? (
                  <div className="mt-5">
                    <EmptyState
                      icon={<FolderOpen size={18} />}
                      title={t("reportsWorkspace.readiness.noProjectsTitle")}
                      description={t(
                        "reportsWorkspace.readiness.noProjectsDescription",
                      )}
                      action={(
                        <Button variant="primary" onClick={onOpenProjects}>
                          <FolderOpen size={15} />
                          {t("reportsWorkspace.readiness.addProject")}
                        </Button>
                      )}
                    />
                  </div>
                ) : filteredProjects.length === 0 ? (
                  <div className="mt-5">
                    <EmptyState
                      icon={<CheckCircle2 size={18} />}
                      title={t("reportsWorkspace.readiness.emptyLensTitle")}
                      description={t(
                        "reportsWorkspace.readiness.emptyLensDescription",
                      )}
                    />
                  </div>
                ) : (
                  <div className="mt-5 grid gap-3 lg:grid-cols-2">
                    {filteredProjects.map((project) => (
                      <ProjectReportCard
                        key={project.id}
                        project={project}
                        onOpen={() => onOpenProjectDetails(project.id)}
                        t={t}
                      />
                    ))}
                  </div>
                )}
              </article>

              <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(360px,0.82fr)]">
                <article className="cf-card p-5">
                  <SectionHeading
                    eyebrow={t("reportsWorkspace.readiness.issuesEyebrow")}
                    title={t("reportsWorkspace.readiness.issuesTitle")}
                    description={t("reportsWorkspace.readiness.issuesDescription")}
                    action={projectDataAvailable && (
                      <span className="cf-badge">
                        {t("reportsWorkspace.readiness.signalCount", {
                          signalCount: topIssues.length,
                        })}
                      </span>
                    )}
                  />
                  {!projectDataAvailable ? unavailableData : topIssues.length === 0 ? (
                    <div className="mt-5">
                      <EmptyState
                        icon={<ShieldCheck size={18} />}
                        title={t("reportsWorkspace.readiness.noIssuesTitle")}
                        description={t(
                          "reportsWorkspace.readiness.noIssuesDescription",
                        )}
                      />
                    </div>
                  ) : (
                    <div className="mt-5 grid gap-3 lg:grid-cols-2">
                      {topIssues.map((issue) => (
                        <CountBar
                          key={issue.key}
                          signal={issue}
                          max={topIssues[0]?.count ?? 1}
                          icon={<CircleDot size={14} />}
                        />
                      ))}
                    </div>
                  )}
                </article>

                <article className="cf-card p-5">
                  <SectionHeading
                    eyebrow={t("reportsWorkspace.readiness.distributionEyebrow")}
                    title={t("reportsWorkspace.readiness.distributionTitle")}
                    description={t("reportsWorkspace.readiness.distributionDescription")}
                  />
                  {projectDataAvailable ? <div className="mt-5 grid gap-3">
                    {buckets.map((bucket) => (
                      <DistributionBand
                        key={bucket.label}
                        label={bucket.label}
                        caption={bucket.caption}
                        count={bucket.count}
                        ready={bucket.ready}
                        width={`${Math.max(
                          bucket.count === 0 ? 0 : 5,
                          (bucket.count / maxBucketCount) * 100,
                        )}%`}
                      />
                    ))}
                  </div> : unavailableData}
                </article>
              </div>
            </div>
          ) : null}

          {activeTab === "activity" ? (
            <div className="space-y-4">
              <article className="cf-card p-5">
                <SectionHeading
                  eyebrow={t("reportsWorkspace.activity.recentEyebrow")}
                  title={t("reportsWorkspace.activity.recentTitle")}
                  description={t("reportsWorkspace.activity.recentDescription")}
                  action={(
                    <Button variant="secondary" onClick={onOpenTaskPacks}>
                      <Archive size={15} />
                      {t("reportsWorkspace.activity.openArchive")}
                    </Button>
                  )}
                />
                {!packDataAvailable ? unavailableData : recentTaskPacks.length === 0 ? (
                  <div className="mt-5">
                    <EmptyState
                      icon={<WandSparkles size={18} />}
                      title={t("reportsWorkspace.activity.emptyTitle")}
                      description={t("reportsWorkspace.activity.emptyDescription")}
                      action={projectDataAvailable && (
                        <Button variant="primary" onClick={onOpenProjects}>
                          <FolderOpen size={15} />
                          {t("reportsWorkspace.activity.pickProject")}
                        </Button>
                      )}
                    />
                  </div>
                ) : (
                  <div className="mt-5 grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
                    {recentTaskPacks.map((taskPack) => (
                      <TaskPackActivityItem
                        key={taskPack.id}
                        taskPack={taskPack}
                        workflowProjection={workflowProjection}
                        onOpen={onOpenTaskPack}
                        locale={locale}
                        t={t}
                      />
                    ))}
                  </div>
                )}
              </article>

              <div className="grid items-start gap-4 xl:grid-cols-2">
                <article className="cf-card p-5">
                  <SectionHeading
                    eyebrow={t("reportsWorkspace.activity.targetsEyebrow")}
                    title={t("reportsWorkspace.activity.targetsTitle")}
                  />
                  {!packDataAvailable ? unavailableData : targetSignals.length === 0 ? (
                    <p className="mt-5 rounded-2xl border border-neutral-900 bg-black/35 p-4 text-sm text-neutral-500">
                      {t("reportsWorkspace.activity.noTargets")}
                    </p>
                  ) : (
                    <div className="mt-5 space-y-3">
                      {targetSignals.map((signal) => (
                        <CountBar
                          key={signal.key}
                          signal={signal}
                          max={targetSignals[0]?.count ?? 1}
                          icon={<AiToolLogo tool={signal.key} size="sm" />}
                          compact
                        />
                      ))}
                    </div>
                  )}
                </article>

                <article className="cf-card p-5">
                  <SectionHeading
                    eyebrow={t("reportsWorkspace.activity.typesEyebrow")}
                    title={t("reportsWorkspace.activity.typesTitle")}
                  />
                  {!packDataAvailable ? unavailableData : taskTypeSignals.length === 0 ? (
                    <p className="mt-5 rounded-2xl border border-neutral-900 bg-black/35 p-4 text-sm text-neutral-500">
                      {t("reportsWorkspace.activity.noTypes")}
                    </p>
                  ) : (
                    <div className="mt-5 space-y-3">
                      {taskTypeSignals.map((signal) => (
                        <CountBar
                          key={signal.key}
                          signal={signal}
                          max={taskTypeSignals[0]?.count ?? 1}
                          icon={<ListChecks size={14} />}
                          compact
                        />
                      ))}
                    </div>
                  )}
                </article>

                <article className="cf-card p-5 xl:col-span-2">
                  <SectionHeading
                    eyebrow={t("reportsWorkspace.activity.modesEyebrow")}
                    title={t("reportsWorkspace.activity.modesTitle")}
                    description={t("reportsWorkspace.activity.modesDescription")}
                  />
                  <div className="mt-5 grid gap-3 md:grid-cols-3">
                    <CompactMetric
                      icon={<Bot size={16} />}
                      label={t("reportsWorkspace.taskPackMode.assisted")}
                      value={packDataAvailable ? assistedCount : "—"}
                      caption={t("reportsWorkspace.activity.assistedCaption")}
                    />
                    <CompactMetric
                      icon={<RefreshCw size={16} />}
                      label={t("reportsWorkspace.taskPackMode.fallback")}
                      value={packDataAvailable ? fallbackCount : "—"}
                      caption={t("reportsWorkspace.activity.fallbackCaption")}
                    />
                    <CompactMetric
                      icon={<Layers3 size={16} />}
                      label={t("reportsWorkspace.taskPackMode.template")}
                      value={packDataAvailable ? templateCount : "—"}
                      caption={t("reportsWorkspace.activity.templateCaption")}
                    />
                  </div>
                </article>
              </div>

              <article className="cf-card p-5">
                <div className="grid gap-4 xl:grid-cols-3">
                  <div className="rounded-[1.35rem] border border-neutral-900 bg-black/35 p-5">
                    <RefreshCw size={18} className="mb-4 text-neutral-500" />
                    <p className="text-sm font-semibold text-white">
                      {t("reportsWorkspace.activity.refreshTitle")}
                    </p>
                    <p className="mt-2 text-sm leading-6 text-neutral-500">
                      {t("reportsWorkspace.activity.refreshDescription")}
                    </p>
                  </div>
                  <div className="rounded-[1.35rem] border border-neutral-900 bg-black/35 p-5">
                    <Layers3 size={18} className="mb-4 text-neutral-500" />
                    <p className="text-sm font-semibold text-white">
                      {t("reportsWorkspace.activity.localTitle")}
                    </p>
                    <p className="mt-2 text-sm leading-6 text-neutral-500">
                      {t("reportsWorkspace.activity.localDescription")}
                    </p>
                  </div>
                  <div className="rounded-[1.35rem] border border-neutral-900 bg-black/35 p-5">
                    <Clock3 size={18} className="mb-4 text-neutral-500" />
                    <p className="text-sm font-semibold text-white">
                      {t("reportsWorkspace.export.title")}
                    </p>
                    <p className="mt-2 text-sm leading-6 text-neutral-500">
                      {exportDescription}
                    </p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        onClick={() => handleExportReport("md")}
                        disabled={!canExport}
                      >
                        <FileText size={14} />
                        .md
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => handleExportReport("txt")}
                        disabled={!canExport}
                      >
                        <Download size={14} />
                        .txt
                      </Button>
                    </div>
                  </div>
                </div>
              </article>
            </div>
          ) : null}

        </motion.div>
      </AnimatePresence>
      </div>

      {openedValidation && (
        <motion.div
          hidden={activeTab !== "validation"}
          initial={{ opacity: 0, y: 8 }}
          animate={activeTab === "validation" ? { opacity: 1, y: 0 } : { opacity: 0, y: 8 }}
          transition={CONTENT_TRANSITION}
        >
          <ValidationLab
            projects={projects}
            projectsReady={projectsStatus === "ready"}
            projectsPlaceholder={projectDataAvailable ? undefined : unknownValue}
            visible={activeTab === "validation"}
            onRunningChange={onValidationRunStateChange}
          />
        </motion.div>
      )}

      <AnimatePresence>
        {exportNotice ? (
          <motion.div
            role={exportNotice.kind === "error" ? "alert" : "status"}
            className="fixed right-6 top-14 z-[120] flex max-w-[420px] items-center gap-3 rounded-2xl border border-white/15 bg-black/95 px-4 py-3 text-sm text-neutral-200 shadow-[0_20px_70px_rgba(0,0,0,0.62)] backdrop-blur-xl"
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={CONTENT_TRANSITION}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/5">
              {exportNotice.kind === "saved" ? <CheckCircle2 size={16} className="text-emerald-300" /> :
                exportNotice.kind === "error" ? <AlertTriangle size={16} className="text-rose-300" /> : <CircleDot size={16} />}
            </span>
            <span>{exportNotice.message}</span>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}
