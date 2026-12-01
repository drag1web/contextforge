import { animate, motion, useMotionValue, useTransform } from "framer-motion";
import { ArrowRight, Eye, FileText, Folder, Gauge, LayoutDashboard, ScanLine, Sparkles } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import contextforgeMarkWhite from "../../assets/brand/contextforge-mark-white.png";
import { appMeta } from "../../config/appMeta";
import "./WorkspaceOverviewPreview.css";

const PROJECTS = [
  { name: "atlas-web", stack: "React · TypeScript", score: 94 },
  { name: "folio-desktop", stack: "Electron · SQLite", score: 86 },
  { name: "ember-api", stack: "Node.js · TypeScript", score: 67 },
] as const;

const TASK_PACKS = [
  { id: "search", project: "atlas-web" },
  { id: "data", project: "folio-desktop" },
  { id: "errors", project: "ember-api" },
] as const;

const METRICS = [
  { id: "needAttention", value: 1 },
  { id: "changedProjects", value: 1 },
  { id: "avgReadiness", value: Math.round(PROJECTS.reduce((total, project) => total + project.score, 0) / PROJECTS.length) },
  { id: "readyProjects", value: PROJECTS.filter((project) => project.score >= 80).length },
] as const;

const NAVIGATION = [
  { id: "dashboard", icon: LayoutDashboard },
  { id: "projects", icon: Folder },
  { id: "scanners", icon: ScanLine },
  { id: "context", icon: Sparkles },
  { id: "taskPacks", icon: FileText },
] as const;

const PREVIEW_EASE = [0.22, 1, 0.36, 1] as const;

function MetricValue({ value, delay, reducedMotion }: { value: number; delay: number; reducedMotion: boolean }) {
  const current = useMotionValue(reducedMotion ? value : 0);
  const rounded = useTransform(current, Math.round);

  useEffect(() => {
    if (reducedMotion) {
      current.set(value);
      return;
    }
    const animation = animate(current, value, { delay, duration: 0.9, ease: PREVIEW_EASE });
    return () => animation.stop();
  }, [current, delay, reducedMotion, value]);

  return <motion.span>{rounded}</motion.span>;
}

export function WorkspaceOverviewPreview({ reducedMotion }: { reducedMotion: boolean }) {
  const { t } = useTranslation();

  function entrance(delay: number, distance = 6) {
    return {
      initial: reducedMotion ? false as const : { opacity: 0, y: distance },
      animate: { opacity: 1, y: 0 },
      transition: { delay: reducedMotion ? 0 : delay, duration: reducedMotion ? 0 : 0.6, ease: PREVIEW_EASE },
    };
  }

  return (
    <motion.figure {...entrance(0.08, 8)} className="workspace-overview-preview">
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
          <span className="workspace-overview-titlebar-location">{t("nav.dashboard")}</span>
        </div>

        <div className="workspace-overview-shell">
          <aside className="workspace-overview-sidebar">
            {NAVIGATION.map(({ id, icon: Icon }) => (
              <div key={id} data-current={id === "dashboard"} className="workspace-overview-nav-item">
                <Icon size={15} strokeWidth={1.7} className="shrink-0" />
                <span>{t(`nav.${id}`)}</span>
              </div>
            ))}
          </aside>

          <div className="workspace-overview-main">
            <div className="workspace-overview-main-header">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="workspace-overview-row-icon"><Gauge size={17} strokeWidth={1.7} /></span>
                <h2 className="workspace-overview-title">{t("dashboard.workspaceOverview")}</h2>
              </div>
              <span className="workspace-overview-tag">{t("dashboard.projectCount", { count: PROJECTS.length })}</span>
            </div>

            <div className="workspace-overview-metrics">
              {METRICS.map(({ id, value }, index) => (
                <motion.div {...entrance(0.28 + index * 0.08)} key={id} className="workspace-overview-metric">
                  <p className="workspace-overview-metric-label">{t(`dashboard.${id}`)}</p>
                  <p className="workspace-overview-metric-value">
                    <MetricValue value={value} delay={0.4 + index * 0.08} reducedMotion={reducedMotion} />
                    {id === "avgReadiness" && <span className="text-xs font-medium text-neutral-400">/100</span>}
                  </p>
                </motion.div>
              ))}
            </div>

            <div className="workspace-overview-lists">
              <motion.section {...entrance(0.68)} className="workspace-overview-list">
                <h3>{t("projectRead.recent")}</h3>
                <ul>
                  {PROJECTS.map(({ name, stack, score }, index) => (
                    <li key={name} className="workspace-overview-project-row">
                      <span className="workspace-overview-row-icon"><Folder size={15} strokeWidth={1.65} /></span>
                      <div className="min-w-0">
                        <p className="workspace-overview-row-title">{name}</p>
                        <p className="workspace-overview-row-meta">{stack}</p>
                      </div>
                      <div className="workspace-overview-score">
                        <span>{score}%</span>
                        <div className="workspace-overview-score-track">
                          <motion.span
                            className="block h-full origin-left rounded-full bg-neutral-300"
                            initial={reducedMotion ? false : { scaleX: 0 }}
                            animate={{ scaleX: score / 100 }}
                            transition={{ duration: reducedMotion ? 0 : 0.95, delay: reducedMotion ? 0 : 0.82 + index * 0.09, ease: PREVIEW_EASE }}
                          />
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </motion.section>

              <motion.section {...entrance(0.83)} className="workspace-overview-list">
                <h3>{t("dashboard.recentTaskPacks")}</h3>
                <ul>
                  {TASK_PACKS.map(({ id, project }) => (
                    <li key={id} className="workspace-overview-pack-row">
                      <span className="workspace-overview-row-icon"><FileText size={15} strokeWidth={1.65} /></span>
                      <div className="min-w-0">
                        <p className="workspace-overview-row-title">{t(`onboarding.tour.steps.dashboard.packs.${id}`)}</p>
                        <p className="workspace-overview-row-meta">{project}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </motion.section>
            </div>

            <motion.div {...entrance(1.02)} className="workspace-overview-quick">
              <h3>{t("dashboard.quickActions")}</h3>
              <div className="flex flex-wrap gap-2">
                <span className="workspace-overview-tag"><Folder size={13} />{t("dashboard.viewProjects")}</span>
                <span className="workspace-overview-tag"><Eye size={13} />{t("dashboard.quickPeek")}</span>
                <span className="workspace-overview-tag"><FileText size={13} />{t("dashboard.openArchive")}<ArrowRight size={12} /></span>
              </div>
            </motion.div>
          </div>
        </div>

        {!reducedMotion && (
          <motion.span
            className="workspace-overview-glint"
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 0.8, 0] }}
            transition={{ duration: 1.2, delay: 1.1, ease: "easeInOut" }}
          />
        )}
      </div>
    </motion.figure>
  );
}
