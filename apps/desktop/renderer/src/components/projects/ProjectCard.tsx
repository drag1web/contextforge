import { useTranslation } from "react-i18next";
import {
  Clock3,
  Eye,
  FileText,
  FolderKanban,
  FolderOpen,
  Info,
  Layers3,
  Package,
  RefreshCw,
  ShieldCheck,
  WandSparkles
} from "lucide-react";

import type { Project } from "../../types";
import type { ProjectRegistration } from "../../types/projectRegistrations";
import { ProjectAccessSettings } from "./ProjectReadAccess";
import { Button } from "../ui/Button";
import { ProjectAwarenessSummary } from "./ProjectAwarenessPanel";

interface UnavailableProjectCardProps {
  registration: ProjectRegistration;
  isLoading: boolean;
  onReconnect: (reference: string) => void;
  onRevoke: (reference: string) => void;
}

interface ProjectCardProps {
  project: Project;
  isLoading: boolean;
  onOpenDetails: () => void;
  onQuickPeek: () => void;
  onRescan: () => void;
  onGenerateAgents: () => void;
  onCreateTaskPack: () => void | Promise<void>;
}

function formatDate(value: string | null, neverLabel: string) {
  if (!value) {
    return neverLabel;
  }

  return new Date(value).toLocaleString();
}

function getReadinessLabel(score: number, t: (key: string) => string) {
  if (score >= 80) return t("projectsPage.ready");
  if (score >= 50) return t("projectsPage.needsPolish");
  return t("projectsPage.needsAttentionStatus");
}

function getReadinessTone(score: number) {
  if (score >= 80) {
    return "cf-health-fill-success";
  }

  if (score >= 50) {
    return "cf-health-fill-warning";
  }

  return "cf-health-fill-danger";
}

function getReadinessWidth(score: number) {
  return `${Math.max(4, Math.min(100, score))}%`;
}

export function ProjectCard(props: ProjectCardProps | UnavailableProjectCardProps) {
  const { t } = useTranslation();
  if (!("registration" in props)) return <AvailableProjectCard {...props} />;
  const { registration, isLoading, onReconnect, onRevoke } = props;
  return (
    <article className="cf-card cf-card-menu p-4">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_286px]">
        <div className="flex min-w-0 items-start gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
            <FolderKanban size={18} />
          </div>
          <div className="min-w-0">
            <h5 className="truncate text-base font-semibold text-white">{registration.name}</h5>
            <p className="mt-1 text-xs text-neutral-400">{t("projectRead.required")}</p>
          </div>
        </div>
        <aside className="grid content-center gap-2 border-t border-neutral-900 pt-4 xl:border-l xl:border-t-0 xl:pl-4 xl:pt-0">
          <Button type="button" variant="secondary" disabled={isLoading}
            aria-label={t("projectRead.reconnectNamed", { name: registration.name })}
            onClick={() => onReconnect(registration.reference)}>
            <FolderOpen size={15} />{t("projectRead.reconnect")}
          </Button>
          {registration.trusted && <ProjectAccessSettings registration={registration} disabled={isLoading}
            onReconnect={onReconnect} onRevoke={onRevoke} />}
        </aside>
      </div>
    </article>
  );
}

function AvailableProjectCard({
  project,
  isLoading,
  onOpenDetails,
  onQuickPeek,
  onRescan,
  onGenerateAgents,
  onCreateTaskPack
}: ProjectCardProps) {
  const { t, i18n } = useTranslation();
  const readSession = Boolean(window.contextforge?.readonlyBackend && !window.contextforge.localTaskPacks);
  const taskPackUnavailable = i18n.resolvedLanguage?.startsWith("ru")
    ? "Создание пакетов задач недоступно в сеансе чтения."
    : "Task Pack creation is unavailable in the READ session.";
  const issuesCount = project.readinessReport.issues.length;
  const readinessLabel = getReadinessLabel(project.readinessScore, t);
  const checksPassed = project.readinessReport.checks.filter((check) => check.passed).length;
  const visibleStack = project.detectedStack.length > 0
    ? project.detectedStack.slice(0, 4)
    : [t("common.unknownStack")];
  const hiddenStackCount = Math.max(0, project.detectedStack.length - visibleStack.length);

  return (
    <article className="cf-card cf-card-menu p-4">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_286px]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <div className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                <FolderKanban size={18} />
              </div>

              <div className="min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <h5 className="truncate text-base font-semibold text-white">
                    {project.name}
                  </h5>
                  <span className="cf-badge">{readinessLabel}</span>
                </div>

                <p className="mt-1 truncate text-xs text-neutral-600">
                  {project.localPath}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-baseline gap-1.5">
              <span className="cf-display-font text-3xl font-semibold leading-none text-white">
                {project.readinessScore}
              </span>
              <span className="text-xs text-neutral-600">/100</span>
            </div>
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-neutral-500">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Layers3 size={13} className="shrink-0 text-neutral-600" />
                  <span className="truncate">
                    {visibleStack.join(" · ")}
                    {hiddenStackCount > 0 ? ` · +${hiddenStackCount}` : ""}
                  </span>
                </span>

                <span className="inline-flex items-center gap-1.5">
                  <Package size={13} className="text-neutral-600" />
                  {project.packageManager ?? t("common.unknown")}
                </span>

                <span className="inline-flex items-center gap-1.5">
                  <Clock3 size={13} className="text-neutral-600" />
                  {formatDate(project.lastScanAt, t("projectsPage.never"))}
                </span>
              </div>

              <div className="mt-4 rounded-full border border-neutral-800/80 bg-black p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.045)]">
                <div className="cf-health-track">
                  <div
                    className={["cf-health-fill", getReadinessTone(project.readinessScore)].join(" ")}
                    style={{ width: getReadinessWidth(project.readinessScore) }}
                  />
                </div>
              </div>

              <ProjectAwarenessSummary
                project={project}
                className="mt-3 rounded-xl border border-neutral-900 bg-black/25 px-3 py-2"
              />
            </div>

            <div className="grid grid-cols-2 overflow-hidden rounded-2xl border border-neutral-900 bg-black/30">
              <div className="p-3.5">
                <div className="mb-2 flex items-center gap-2 text-neutral-600">
                  <ShieldCheck size={14} />
                  <span className="cf-tech-label text-[10px] uppercase">
                    {t("projectsPage.checks")}
                  </span>
                </div>
                <p className="text-sm font-semibold text-white">
                  {checksPassed}/{project.readinessReport.checks.length}
                </p>
              </div>

              <div className="border-l border-neutral-900 p-3.5">
                <div className="mb-2 flex items-center gap-2 text-neutral-600">
                  <FileText size={14} />
                  <span className="cf-tech-label text-[10px] uppercase">
                    {t("projectsPage.issues")}
                  </span>
                </div>
                <p className="text-sm font-semibold text-white">{issuesCount}</p>
              </div>
            </div>
          </div>
        </div>

        <aside className="grid content-center gap-2 border-t border-neutral-900 pt-4 xl:border-l xl:border-t-0 xl:pl-4 xl:pt-0">
          <Button
            variant="primary"
            disabled={isLoading || readSession}
            title={readSession ? taskPackUnavailable : undefined}
            aria-label={readSession ? taskPackUnavailable : undefined}
            onClick={onCreateTaskPack}
            className="justify-center rounded-xl"
          >
            <WandSparkles size={15} />
            {t("projectsPage.createTaskPack")}
          </Button>

          <div className="grid grid-cols-[minmax(0,1fr)_40px] gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={isLoading}
              onClick={onOpenDetails}
              className="justify-center rounded-xl"
            >
              <Info size={15} />
              {t("projectsPage.projectDetails")}
            </Button>

            <button
              type="button"
              disabled={isLoading}
              onClick={onQuickPeek}
              aria-label={t("quickPeek.title")}
              title={t("quickPeek.title")}
              className="grid size-10 place-items-center rounded-xl border border-neutral-900 bg-black/40 text-neutral-600 transition hover:border-neutral-700 hover:bg-neutral-950 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Eye size={15} />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="secondary"
              disabled={isLoading}
              onClick={onGenerateAgents}
              className="justify-center rounded-xl px-2"
            >
              <FileText size={15} />
              AGENTS.md
            </Button>

            <Button
              variant="secondary"
              disabled={isLoading}
              onClick={onRescan}
              className="justify-center rounded-xl px-2"
            >
              <RefreshCw size={15} />
              {t("projectsPage.rescan")}
            </Button>
          </div>
        </aside>
      </div>
    </article>
  );
}
