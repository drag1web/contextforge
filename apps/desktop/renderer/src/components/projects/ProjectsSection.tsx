import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type ReactNode,
} from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  FolderOpen,
  Gauge,
  Search,
  SlidersHorizontal,
  X
} from "lucide-react";

import type { ProjectRegistrationState } from "../../types/projectRegistrations";
import { getWorkspaceProjectEntries, ProjectLoadNotice } from "./ProjectReadAccess";
import type { Project } from "../../types";
import { WorkspacePageHeader } from "../layout/WorkspacePageHeader";
import { Button } from "../ui/Button";
import { HorizontalSlidingSelector } from "../ui/SlidingSelectors";
import {
  CustomSelect,
  type SelectOption
} from "../ui/CustomSelect";
import { ProjectCard } from "./ProjectCard";
import { hasExternalFileDrag } from "../../utils/dragAndDrop";

interface ProjectsSectionProps {
  projects: Project[];
  registrations: ProjectRegistrationState;
  onRestoreProject: (reference: string) => void;
  onRevokeProjectTrust: (reference: string) => void;
  onRetryRegistrations: () => void;
  isLoading: boolean;
  onAddProject: () => void;
  onDropProjectFolder: (file: File) => Promise<boolean>;
  onRescanProject: (project: Project) => void;
  onGenerateAgents: (project: Project) => void;
  onCreateTaskPack: (project: Project) => void | Promise<void>;
  onOpenProjectDetails: (project: Project) => void;
  onQuickPeekProject: (project: Project) => void;
}

type ReadinessFilter = "all" | "low" | "medium" | "high";
type SortMode = "lastScan" | "readinessLow" | "readinessHigh" | "name";

interface ReadinessOption {
  value: ReadinessFilter;
  label: string;
  description: string;
}

const PROJECT_CARD_TRANSITION = {
  duration: 0.22,
  ease: [0.16, 1, 0.3, 1]
} as const;

function getSingleDroppedDirectory(dataTransfer: DataTransfer) {
  const fileItems = Array.from(dataTransfer.items).filter(
    (item) => item.kind === "file",
  );
  if (fileItems.length !== 1) return null;

  const entry = fileItems[0].webkitGetAsEntry?.();
  if (!entry?.isDirectory) return null;

  return fileItems[0].getAsFile();
}

function ProjectFolderDropSurface({
  disabled,
  onDropProjectFolder,
  children,
}: {
  disabled: boolean;
  onDropProjectFolder: (file: File) => Promise<boolean>;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [isActive, setIsActive] = useState(false);
  const [feedbackKey, setFeedbackKey] = useState<string | null>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!feedbackKey) return;
    const timeout = window.setTimeout(() => setFeedbackKey(null), 2600);
    return () => window.clearTimeout(timeout);
  }, [feedbackKey]);

  function resetDragState() {
    dragDepthRef.current = 0;
    setIsActive(false);
  }

  function handleDragEnter(event: ReactDragEvent<HTMLDivElement>) {
    if (!hasExternalFileDrag(event.dataTransfer)) return;

    event.preventDefault();
    if (!disabled && getSingleDroppedDirectory(event.dataTransfer)) {
      dragDepthRef.current += 1;
      setIsActive(true);
    }
  }

  function handleDragLeave(event: ReactDragEvent<HTMLDivElement>) {
    if (!hasExternalFileDrag(event.dataTransfer) || !isActive) return;

    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsActive(false);
  }

  function handleDragOver(event: ReactDragEvent<HTMLDivElement>) {
    if (!hasExternalFileDrag(event.dataTransfer)) return;

    event.preventDefault();
    event.dataTransfer.dropEffect =
      !disabled && getSingleDroppedDirectory(event.dataTransfer)
        ? "copy"
        : "none";
  }

  async function handleDrop(event: ReactDragEvent<HTMLDivElement>) {
    if (!hasExternalFileDrag(event.dataTransfer)) return;

    event.preventDefault();
    resetDragState();

    const directory = getSingleDroppedDirectory(event.dataTransfer);
    if (!directory) {
      setFeedbackKey("dragAndDrop.invalidProjectFolder");
      return;
    }

    if (disabled) {
      setFeedbackKey("dragAndDrop.workspaceBusy");
      return;
    }

    const added = await onDropProjectFolder(directory);
    if (!added) setFeedbackKey("dragAndDrop.invalidProjectFolder");
  }

  return (
    <div
      className="relative min-w-0"
      data-contextforge-drop-target="project-folder"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={(event) => void handleDrop(event)}
    >
      {children}

      <AnimatePresence>
        {isActive ? (
          <motion.div
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="pointer-events-none absolute inset-0 z-40 grid place-items-center rounded-[1.4rem] border border-white/35 bg-black/90 p-6 shadow-[inset_0_0_0_4px_rgba(255,255,255,0.035)]"
          >
            <div className="max-w-md text-center">
              <span className="mx-auto grid size-11 place-items-center rounded-2xl border border-white/20 bg-white/[0.06] text-white">
                <FolderOpen size={19} />
              </span>
              <p className="mt-3 text-sm font-semibold text-white">
                {t("dragAndDrop.releaseProjectFolder")}
              </p>
              <p className="mt-1 text-xs leading-5 text-neutral-500">
                {t("dragAndDrop.projectFolderUsesExistingFlow")}
              </p>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {feedbackKey ? (
        <p
          role="status"
          aria-live="polite"
          className="absolute right-3 top-3 z-40 max-w-[min(360px,calc(100%-24px))] rounded-xl border border-red-300/20 bg-neutral-950 px-3 py-2 text-xs leading-5 text-red-200 shadow-xl"
        >
          {t(feedbackKey)}
        </p>
      ) : null}
    </div>
  );
}

function normalize(value: unknown) {
  return String(value ?? "").toLowerCase();
}

function getAverageReadiness(projects: Project[]) {
  if (projects.length === 0) {
    return null;
  }

  const total = projects.reduce((sum, project) => sum + project.readinessScore, 0);

  return Math.round(total / projects.length);
}

function getDateValue(project: Project) {
  return new Date(
    project.lastScanAt ?? project.updatedAt ?? project.createdAt
  ).getTime();
}

function getReadinessLabel(score: number) {
  if (score >= 80) return "High";
  if (score >= 50) return "Medium";
  return "Low";
}

function WorkspaceStat({
  icon,
  label,
  value
}: {
  icon: ReactNode;
  label: string;
  value: string | number;
}) {
  return (
    <div className="min-w-0 p-4 lg:border-l lg:border-neutral-900 lg:first:border-l-0">
      <div className="mb-3 flex items-center gap-2 text-neutral-600">
        {icon}
        <span className="cf-tech-label truncate text-[10px] uppercase">{label}</span>
      </div>
      <p className="cf-display-font truncate text-3xl font-semibold leading-none text-white">
        {value}
      </p>
    </div>
  );
}

export function ProjectsSection({
  projects,
  registrations,
  onRestoreProject,
  onRevokeProjectTrust,
  onRetryRegistrations,
  isLoading,
  onAddProject,
  onDropProjectFolder,
  onRescanProject,
  onGenerateAgents,
  onCreateTaskPack,
  onOpenProjectDetails,
  onQuickPeekProject
}: ProjectsSectionProps) {
  const { t } = useTranslation();
  const panelId = useId();
  const reducedMotion = useReducedMotion();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [readinessFilter, setReadinessFilter] = useState<ReadinessFilter>("all");
  const [stackFilter, setStackFilter] = useState("all");
  const [packageFilter, setPackageFilter] = useState("all");
  const [sortMode, setSortMode] = useState<SortMode>("lastScan");
  const entries = useMemo(() => getWorkspaceProjectEntries(projects, registrations), [projects, registrations]);
  const registeredCount = registrations.status === "ready" ? registrations.data.total : "—";

  const readinessOptions = useMemo<ReadinessOption[]>(
    () => [
      {
        value: "all",
        label: t("projectsPage.all"),
        description: t("projectsPage.everyProject")
      },
      {
        value: "low",
        label: t("projectsPage.low"),
        description: t("projectsPage.below50")
      },
      {
        value: "medium",
        label: t("projectsPage.medium"),
        description: t("projectsPage.range50")
      },
      {
        value: "high",
        label: t("projectsPage.high"),
        description: t("projectsPage.range80")
      }
    ],
    [t]
  );

  const localizedSortOptions = useMemo<SelectOption<SortMode>[]>(
    () => [
      {
        value: "lastScan",
        label: t("projectsPage.latestScan")
      },
      {
        value: "readinessLow",
        label: t("projectsPage.readinessLowFirst")
      },
      {
        value: "readinessHigh",
        label: t("projectsPage.readinessHighFirst")
      },
      {
        value: "name",
        label: t("projectsPage.name")
      }
    ],
    [t]
  );

  const stackOptions: SelectOption<string>[] = useMemo(() => {
    const stacks = [
      ...new Set(projects.flatMap((project) => project.detectedStack))
    ]
      .filter(Boolean)
      .sort();

    return [
      {
        value: "all",
        label: t("projectsPage.allStacks")
      },
      ...stacks.map((stack) => ({
        value: stack,
        label: stack
      }))
    ];
  }, [projects, t]);

  const packageOptions: SelectOption<string>[] = useMemo(() => {
    const packageManagers = [
      ...new Set(projects.map((project) => project.packageManager ?? t("common.unknown")))
    ]
      .filter(Boolean)
      .sort();

    return [
      {
        value: "all",
        label: t("projectsPage.allPackageManagers")
      },
      ...packageManagers.map((manager) => ({
        value: manager,
        label: manager
      }))
    ];
  }, [projects, t]);

  const filteredProjects = useMemo(() => {
    const normalizedQuery = normalize(query).trim();

    return entries
      .filter(({ project, registration }) => {
        if (!project) {
          return readinessFilter === "all" && stackFilter === "all" && packageFilter === "all" &&
            normalize(registration.name).includes(normalizedQuery);
        }

        const searchableText = [
          project.name,
          project.localPath,
          project.packageManager,
          project.detectedStack.join(" "),
          project.readinessScore,
          getReadinessLabel(project.readinessScore)
        ]
          .map(normalize)
          .join(" ");

        const matchesQuery =
          normalizedQuery.length === 0 || searchableText.includes(normalizedQuery);

        const matchesReadiness =
          readinessFilter === "all" ||
          (readinessFilter === "low" && project.readinessScore < 50) ||
          (readinessFilter === "medium" &&
            project.readinessScore >= 50 &&
            project.readinessScore < 80) ||
          (readinessFilter === "high" && project.readinessScore >= 80);

        const matchesStack =
          stackFilter === "all" || project.detectedStack.includes(stackFilter);

        const matchesPackage =
          packageFilter === "all" ||
          (project.packageManager ?? t("common.unknown")) === packageFilter;

        return matchesQuery && matchesReadiness && matchesStack && matchesPackage;
      })
      .sort((a, b) => {
        if (sortMode === "name") {
          return (a.project?.name ?? a.registration!.name).localeCompare(b.project?.name ?? b.registration!.name);
        }

        if (sortMode === "readinessLow" || sortMode === "readinessHigh") {
          if (!a.project || !b.project) return Number(Boolean(b.project)) - Number(Boolean(a.project));
          const difference = a.project.readinessScore - b.project.readinessScore;
          return sortMode === "readinessLow" ? difference : -difference;
        }

        const date = (entry: typeof a) => entry.project ? getDateValue(entry.project) : Date.parse(entry.registration!.updatedAt) || 0;
        return date(b) - date(a);
      });
  }, [entries, packageFilter, query, readinessFilter, sortMode, stackFilter, t]);

  const averageReadiness = getAverageReadiness(projects);
  const lowReadinessCount = projects.filter((project) => project.readinessScore < 50).length;
  const activeReadinessIndex = readinessOptions.findIndex(
    (option) => option.value === readinessFilter
  );

  const activeFilterCount = [
    readinessFilter !== "all",
    stackFilter !== "all",
    packageFilter !== "all",
    sortMode !== "lastScan",
  ].filter(Boolean).length;
  const canResetFilters = query.trim().length > 0 || activeFilterCount > 0;

  function clearFilters() {
    setQuery("");
    setReadinessFilter("all");
    setStackFilter("all");
    setPackageFilter("all");
    setSortMode("lastScan");
  }

  if (entries.length === 0) {
    if (registrations.status !== "ready") {
      return <ProjectLoadNotice registrations={registrations} onRetry={onRetryRegistrations} />;
    }
    return (
      <ProjectFolderDropSurface disabled={isLoading} onDropProjectFolder={onDropProjectFolder}>
      <section className="cf-card flex min-h-72 flex-col items-center justify-center p-8 text-center">
        <div className="mb-5 flex size-12 items-center justify-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
          <FolderOpen size={22} />
        </div>

        <h5 className="text-base font-medium text-white">{t("projectsPage.noProjects")}</h5>

        <p className="mt-2 max-w-md text-sm leading-6 text-neutral-500">
          {t("projectsPage.noProjectsDescription")}
        </p>

        <Button
          onClick={onAddProject}
          disabled={isLoading}
          variant="secondary"
          className="mt-6"
        >
          <FolderOpen size={16} />
          {t("projectsPage.selectFolder")}
        </Button>
      </section>
      </ProjectFolderDropSurface>
    );
  }

  return (
    <ProjectFolderDropSurface
      disabled={isLoading}
      onDropProjectFolder={onDropProjectFolder}
    >
    <section className="space-y-4">
      <WorkspacePageHeader
        icon={<FolderOpen size={18} />}
        eyebrow={t("projectsPage.workspaceKicker")}
        title={t("projectsPage.projects")}
        description={t("projectsPage.workspaceDescription")}
        aside={
          <div className="grid w-full grid-cols-3 overflow-hidden rounded-2xl border border-neutral-900 bg-black/30 xl:w-[420px]">
            <WorkspaceStat
              icon={<FolderOpen size={14} />}
              label={t("projectsPage.projects")}
              value={registeredCount}
            />
            <WorkspaceStat
              icon={<Gauge size={14} />}
              label={t("projectsPage.avgReadiness")}
              value={averageReadiness ?? "—"}
            />
            <WorkspaceStat
              icon={<AlertTriangle size={14} />}
              label={t("projectsPage.needAttention")}
              value={lowReadinessCount}
            />
          </div>
        }
      />

      <ProjectLoadNotice registrations={registrations} onRetry={onRetryRegistrations} />
      <div className="cf-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-0 flex-[1_1_18rem]">
            <Search
              size={16}
              aria-hidden="true"
              className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-neutral-600"
            />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("projectsPage.searchPlaceholder")}
              aria-label={t("projectsPage.searchPlaceholder")}
              className="h-11 w-full rounded-2xl border border-neutral-900 bg-black/45 pl-11 pr-4 text-sm text-white outline-none transition placeholder:text-neutral-700 hover:border-neutral-800 focus:border-white/40 focus:bg-black/70 focus:ring-4 focus:ring-white/5"
            />
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-3">
            <span role="status" className="cf-badge">
              {t("projectsPage.results", { count: filteredProjects.length })}
            </span>

            <Button
              type="button"
              className="h-11 shrink-0 whitespace-nowrap aria-expanded:border-neutral-600"
              aria-controls={panelId}
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen((open) => !open)}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              {t("projectsPage.filters")}
              {activeFilterCount > 0 && (
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-neutral-200 text-[11px] font-semibold text-black">
                  {activeFilterCount}
                </span>
              )}
            </Button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {filtersOpen && (
            <motion.div
              id={panelId}
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="overflow-hidden"
            >
              <div className="mt-3 grid gap-2.5 rounded-2xl border border-neutral-900 bg-black/30 p-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <HorizontalSlidingSelector
                    items={readinessOptions}
                    activeIndex={activeReadinessIndex}
                    getItemKey={(option) => option.value}
                    onSelect={(option) => setReadinessFilter(option.value)}
                    ariaLabel={t("projectsPage.readiness")}
                    className="max-w-lg flex-[1_1_19rem]"
                    itemClassName="h-10 px-2 text-left"
                    renderItem={(option, isActive) => (
                      <div className="min-w-0 px-1">
                        <p className={[
                          "truncate text-xs font-semibold",
                          isActive ? "text-black" : "text-neutral-200"
                        ].join(" ")}>
                          {option.label}
                        </p>
                        <p className={[
                          "mt-0.5 truncate text-[10px]",
                          isActive ? "text-neutral-500" : "text-neutral-700"
                        ].join(" ")}>
                          {option.description}
                        </p>
                      </div>
                    )}
                  />

                  <button
                    type="button"
                    onClick={clearFilters}
                    disabled={!canResetFilters}
                    className="cf-invert-action ml-auto inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs disabled:pointer-events-none disabled:opacity-40"
                  >
                    <X size={13} aria-hidden="true" />
                    {t("projectsPage.clearFilters")}
                  </button>
                </div>

                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-2.5">
                  <CustomSelect
                    value={stackFilter}
                    options={stackOptions}
                    onChange={setStackFilter}
                    placeholder={t("projectsPage.selectFilterOption")}
                  />
                  <CustomSelect
                    value={packageFilter}
                    options={packageOptions}
                    onChange={setPackageFilter}
                    placeholder={t("projectsPage.selectFilterOption")}
                  />
                  <CustomSelect<SortMode>
                    value={sortMode}
                    options={localizedSortOptions}
                    onChange={setSortMode}
                    placeholder={t("projectsPage.selectFilterOption")}
                  />
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {registrations.status === "ready" && registrations.data.total > entries.length && (
        <p className="px-1 text-xs text-neutral-500">
          {t("projectRead.limited", { shown: entries.length, count: registrations.data.total })}
        </p>
      )}
      <AnimatePresence mode="wait" initial={false}>
        {filteredProjects.length === 0 ? (
          <motion.div
            key="empty"
            initial={{ opacity: 0, y: 14, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.985 }}
            transition={PROJECT_CARD_TRANSITION}
            className="cf-card flex min-h-60 flex-col items-center justify-center p-8 text-center"
          >
            <div className="mb-5 flex size-12 items-center justify-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
              <Search size={22} />
            </div>

            <h5 className="text-base font-medium text-white">{t("projectsPage.noMatching")}</h5>

            <p className="mt-2 max-w-md text-sm leading-6 text-neutral-500">
              {t("projectsPage.noMatchingDescription")}
            </p>
          </motion.div>
        ) : (
          <motion.div
            key={[
              "list",
              query.trim(),
              readinessFilter,
              stackFilter,
              packageFilter,
              sortMode
            ].join(":")}
            className="grid gap-3"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={PROJECT_CARD_TRANSITION}
          >
            {filteredProjects.map(({ project, registration }, index) => (
              <motion.div
                key={registration?.reference ?? project?.id}
                initial={{ opacity: 0, y: 12 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  transition: {
                    ...PROJECT_CARD_TRANSITION,
                    delay: Math.min(index * 0.018, 0.09)
                  }
                }}
                style={{ willChange: "opacity, transform" }}
              >
                {project ? <ProjectCard
                  project={project}
                  isLoading={isLoading}
                  onOpenDetails={() => onOpenProjectDetails(project)}
                  onQuickPeek={() => onQuickPeekProject(project)}
                  onRescan={() => onRescanProject(project)}
                  onGenerateAgents={() => onGenerateAgents(project)}
                  onCreateTaskPack={() => onCreateTaskPack(project)}
                /> : <ProjectCard registration={registration} isLoading={isLoading}
                  onReconnect={onRestoreProject} onRevoke={onRevokeProjectTrust} />}
              </motion.div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
    </ProjectFolderDropSurface>
  );
}
