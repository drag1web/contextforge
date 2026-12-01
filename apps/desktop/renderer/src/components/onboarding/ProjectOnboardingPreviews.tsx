import { animate, motion, useMotionValue, useTransform } from "framer-motion";
import {
  CheckCircle2, ChevronDown, FileText, Folder, FolderKanban, FolderPlus, GitBranch,
  LayoutDashboard, RefreshCw, Search, ShieldCheck, SlidersHorizontal, XCircle,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import contextforgeMarkWhite from "../../assets/brand/contextforge-mark-white.png";
import { appMeta } from "../../config/appMeta";
import "./WorkspaceOverviewPreview.css";
import "./ProjectOnboardingPreviews.css";

const EASE = [0.22, 1, 0.36, 1] as const;

const PROJECTS = {
  existing: { name: "atlas-web", stack: "React · TypeScript", score: 94 },
  added: { name: "relay-api", stack: "Node.js · TypeScript", score: 75 },
};

const PASSED_CHECKS = [
  { key: "readme", evidence: "README.md", points: 12 },
  { key: "build-script", evidence: "npm run build", points: 12 },
  { key: "tests", evidence: "tests/relay.test.ts", points: 10 },
] as const;

const MISSING_CHECKS = [
  { key: "agents", points: 15 },
  { key: "test-script", points: 10 },
] as const;

const PASSED_COUNT = 8;
const NAVIGATION = [
  { key: "dashboard", icon: LayoutDashboard },
  { key: "projects", icon: Folder },
  { key: "taskPacks", icon: FileText },
] as const;

function entrance(reducedMotion: boolean, delay: number) {
  return {
    initial: reducedMotion ? false as const : { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0 },
    transition: { delay: reducedMotion ? 0 : delay, duration: reducedMotion ? 0 : 0.5, ease: EASE },
  };
}

function ProjectPreviewFrame({ location, children, reducedMotion }: {
  location: string;
  children: ReactNode;
  reducedMotion: boolean;
}) {
  const { t } = useTranslation();

  return (
    <motion.figure {...entrance(reducedMotion, 0.08)} className="workspace-overview-preview project-lesson-preview">
      <figcaption className="mb-2.5 flex items-center justify-end gap-2 text-xs font-medium text-neutral-400">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-neutral-400" />
        {t("onboarding.lesson.illustrativeExample")}
      </figcaption>
      <div aria-hidden="true" className="workspace-overview-window">
        <div className="workspace-overview-titlebar">
          <div className="flex items-center gap-2">
            <img src={contextforgeMarkWhite} alt="" className="size-5 object-contain" draggable={false} />
            <span className="cf-brand-font text-xs font-semibold text-white">{appMeta.name}</span>
          </div>
          <span className="workspace-overview-titlebar-location">{location}</span>
        </div>
        <div className="workspace-overview-shell">
          <aside className="workspace-overview-sidebar">
            {NAVIGATION.map(({ key, icon: Icon }) => (
              <div key={key} data-current={key === "projects"} className="workspace-overview-nav-item">
                <Icon size={15} strokeWidth={1.7} className="shrink-0" />
                <span>{t(`nav.${key}`)}</span>
              </div>
            ))}
          </aside>
          <div className="workspace-overview-main project-lesson-main">{children}</div>
        </div>
      </div>
    </motion.figure>
  );
}

function ProjectTrack({ value, delay, reducedMotion, onComplete }: {
  value: number;
  delay: number;
  reducedMotion: boolean;
  onComplete?: () => void;
}) {
  return (
    <div className="project-lesson-track">
      <motion.span
        initial={reducedMotion ? false : { scaleX: 0 }}
        animate={{ scaleX: value / 100 }}
        transition={{ delay: reducedMotion ? 0 : delay, duration: reducedMotion ? 0 : 0.95, ease: EASE }}
        onAnimationComplete={onComplete}
      />
    </div>
  );
}

function ProjectRow({ project, added = false, reducedMotion }: {
  project: typeof PROJECTS.existing;
  added?: boolean;
  reducedMotion: boolean;
}) {
  const { t } = useTranslation();
  const [scanComplete, setScanComplete] = useState(false);
  const scanning = added && !reducedMotion && !scanComplete;
  const delay = added ? 0.55 : 0.2;

  return (
    <motion.article {...entrance(reducedMotion, delay)} className="project-lesson-project-card">
      <div className="project-lesson-project-info">
        <span className="workspace-overview-row-icon"><FolderKanban size={16} /></span>
        <div className="min-w-0">
          <h3 className="truncate font-semibold text-white">{project.name}</h3>
          <p className="project-lesson-muted truncate">{project.stack}</p>
        </div>
      </div>
      <div className="project-lesson-project-score" data-demo-scan={added ? (scanning ? "scanning" : "complete") : undefined}>
        <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="project-lesson-muted">
            {t(scanning ? "common.scanning" : "projectsPage.readiness")}
          </span>
          <span className="font-semibold tabular-nums text-white">{scanning ? "—" : `${project.score}/100`}</span>
        </div>
        {scanning ? (
          <ProjectTrack key="scan" value={100} delay={0.75} reducedMotion={false} onComplete={() => setScanComplete(true)} />
        ) : (
          <ProjectTrack key="readiness" value={project.score} delay={added ? 0 : 0.3} reducedMotion={reducedMotion || added} />
        )}
      </div>
      <div className="project-lesson-project-actions">
        {added && !scanning && (
          <motion.span {...entrance(reducedMotion, 0)} className="project-lesson-scan-result">
            <CheckCircle2 size={13} />
            {t("projectsPage.scanComplete")}
          </motion.span>
        )}
        {(!added || !scanning) && (
          <span className="project-lesson-control">
            {t("projectsPage.projectDetails")}
          </span>
        )}
      </div>
    </motion.article>
  );
}

export function ProjectsOnboardingPreview({ reducedMotion }: { reducedMotion: boolean }) {
  const { t } = useTranslation();

  return (
    <ProjectPreviewFrame location={t("nav.projects")} reducedMotion={reducedMotion}>
      <div className="workspace-overview-main-header">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="workspace-overview-row-icon"><Folder size={17} /></span>
          <h2 className="workspace-overview-title">{t("projectsPage.projects")}</h2>
        </div>
        <span className="project-lesson-control project-lesson-primary">
          <FolderPlus size={14} />{t("common.addProject")}
        </span>
      </div>
      <div className="project-lesson-filters">
        <div className="project-lesson-filter-toolbar">
          <span className="project-lesson-search">
            <Search size={14} className="shrink-0" />
            <span className="truncate">{t("projectsPage.searchPlaceholder")}</span>
          </span>
          <span className="project-lesson-muted whitespace-nowrap">{t("projectsPage.results", { count: 2 })}</span>
          <span className="project-lesson-control">
            <SlidersHorizontal size={14} />{t("projectsPage.filters")}
          </span>
        </div>
        <div className="project-lesson-filter-panel">
          <div className="project-lesson-segments">
            {["all", "low", "medium", "high"].map((id) => (
              <span key={id} data-selected={id === "all"}>{t(`projectsPage.${id}`)}</span>
            ))}
          </div>
          <div className="project-lesson-dropdowns">
            {["allStacks", "allPackageManagers", "latestScan"].map((id) => (
              <span key={id} className="project-lesson-control">
                <span className="truncate">{t(`projectsPage.${id}`)}</span>
                <ChevronDown size={12} className="shrink-0" />
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="project-lesson-cards">
        <ProjectRow project={PROJECTS.added} added reducedMotion={reducedMotion} />
        <ProjectRow project={PROJECTS.existing} reducedMotion={reducedMotion} />
      </div>
    </ProjectPreviewFrame>
  );
}

function ReadinessScore({ reducedMotion }: { reducedMotion: boolean }) {
  const { t } = useTranslation();
  const score = useMotionValue(reducedMotion ? PROJECTS.added.score : 0);
  const rounded = useTransform(score, Math.round);

  useEffect(() => {
    if (reducedMotion) {
      score.set(PROJECTS.added.score);
      return;
    }
    const animation = animate(score, PROJECTS.added.score, { delay: 0.85, duration: 0.95, ease: EASE });
    return () => animation.stop();
  }, [reducedMotion, score]);

  return (
    <div className="project-lesson-readiness-score">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="project-lesson-muted">{t("projectDetailsPage.readiness.aiReadiness")}</span>
        <span className="font-semibold tabular-nums text-white">
          <motion.span data-demo-score>{rounded}</motion.span><span className="project-lesson-muted">/100</span>
        </span>
      </div>
      <ProjectTrack value={PROJECTS.added.score} delay={0.85} reducedMotion={reducedMotion} />
    </div>
  );
}

export function ReadinessOnboardingPreview({ reducedMotion }: { reducedMotion: boolean }) {
  const { t } = useTranslation();
  const project = PROJECTS.added;

  return (
    <ProjectPreviewFrame location={t("nav.projects") + " › " + project.name} reducedMotion={reducedMotion}>
      <div className="workspace-overview-main-header">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="workspace-overview-row-icon"><FolderKanban size={17} /></span>
          <div className="min-w-0">
            <p className="project-lesson-muted">{t("projectDetailsPage.localRepository")}</p>
            <h2 className="workspace-overview-title">{project.name}</h2>
          </div>
        </div>
        <span className="project-lesson-control"><RefreshCw size={13} />{t("projectDetailsPage.actions.rescan")}</span>
      </div>

      <div className="project-lesson-summary">
        <div className="project-lesson-summary-tile">
          <span className="project-lesson-muted">{t("projectDetailsPage.summary.checks")}</span>
          <span className="font-semibold tabular-nums text-white">{PASSED_COUNT}/{PASSED_COUNT + MISSING_CHECKS.length}</span>
        </div>
        <div className="project-lesson-summary-tile">
          <span className="project-lesson-muted">{t("projectDetailsPage.summary.attention")}</span>
          <span className="font-semibold tabular-nums text-white">{MISSING_CHECKS.length}</span>
        </div>
        <ReadinessScore reducedMotion={reducedMotion} />
      </div>

      <div className="project-lesson-segments">
        <span><LayoutDashboard size={13} />{t("projectDetailsPage.tabs.overview")}</span>
        <span data-selected="true"><ShieldCheck size={13} />{t("projectDetailsPage.tabs.readiness")}</span>
        <span><GitBranch size={13} />{t("projectDetailsPage.tabs.changes")}</span>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-white">{t("projectDetailsPage.readiness.evidenceTitle")}</h3>
          <div className="project-lesson-segments project-lesson-subtabs">
            {["priorities", "checks", "scanner"].map((id) => (
              <span key={id} data-selected={id === "checks"}>{t(`projectDetailsPage.readinessPanel.tabs.${id}`)}</span>
            ))}
          </div>
        </div>
        <div className="project-lesson-check-groups">
          <section className="project-lesson-check-list">
            <h4>{t("projectDetailsPage.readinessPanel.passed")}</h4>
            <ul>
              {PASSED_CHECKS.map(({ key, evidence, points }, index) => (
                <motion.li key={key} {...entrance(reducedMotion, 0.36 + index * 0.16)} data-demo-check>
                  <CheckCircle2 size={14} className="shrink-0 text-neutral-300" />
                  <div className="min-w-0">
                    <p>{t(`projectDetailsPage.readinessChecks.${key}.label`)}</p>
                    <p className="project-lesson-muted truncate">{evidence}</p>
                  </div>
                  <span className="project-lesson-points">+{points}</span>
                </motion.li>
              ))}
            </ul>
            <p className="project-lesson-more project-lesson-muted">
              {t("projectDetailsPage.counts.more", { count: PASSED_COUNT - PASSED_CHECKS.length })}
            </p>
          </section>
          <section className="project-lesson-check-list">
            <h4>{t("projectDetailsPage.readinessPanel.needsAttention")}</h4>
            <ul>
              {MISSING_CHECKS.map(({ key, points }, index) => (
                <motion.li key={key} {...entrance(reducedMotion, 0.84 + index * 0.16)} data-demo-check>
                  <XCircle size={14} className="shrink-0 text-neutral-400" />
                  <div className="min-w-0">
                    <p>{t(`projectDetailsPage.readinessChecks.${key}.label`)}</p>
                    <p className="project-lesson-muted">{t(`onboarding.tour.steps.details.recommendations.${key}`)}</p>
                  </div>
                  <span className="project-lesson-points">0/{points}</span>
                </motion.li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </ProjectPreviewFrame>
  );
}
