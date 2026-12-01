import { animate, motion, useMotionValue, useTransform, type MotionValue } from "framer-motion";
import {
  AlertCircle, Database, FileText, Folder, GitBranch, GitCompareArrows, Languages,
  LockKeyhole, Settings, ShieldCheck, SlidersHorizontal, type LucideIcon,
} from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import contextforgeMarkWhite from "../../assets/brand/contextforge-mark-white.png";
import { appMeta } from "../../config/appMeta";
import "./WorkspaceOverviewPreview.css";
import "./WorkflowOnboardingPreviews.css";
import "./WorkspaceToolsOnboardingPreviews.css";

const COPY = "onboarding.workspaceTools";
const DETAILS = "projectDetailsPage";
const DIFF = "projectDetailsPage.diff";
const PROJECT = "relay-api";
const BRANCH = "feature/api-errors";
const EASE = [0.22, 1, 0.36, 1] as const;

const EXAMPLE_FILES = [
  { path: "src/http/error-handler.ts", scope: "staged", status: "modified", added: 19, deleted: 7 },
  { path: "src/routes/jobs.ts", scope: "unstaged", status: "modified", added: 9, deleted: 4 },
  { path: "docs/api-errors.md", scope: "untracked", status: "new", added: 0, deleted: 0 },
] as const;

const METRICS = [
  { id: "files", prefix: "", value: EXAMPLE_FILES.length },
  { id: "added", prefix: "+", value: EXAMPLE_FILES.reduce((total, file) => total + file.added, 0) },
  { id: "deleted", prefix: "−", value: EXAMPLE_FILES.reduce((total, file) => total + file.deleted, 0) },
] as const;

const DIFF_SIGNALS = ["coreApi", "noTests", "untracked"] as const;
const NAVIGATION = [
  { id: "projects", icon: Folder },
  { id: "taskPacks", icon: FileText },
  { id: "settings", icon: Settings },
] as const;

type PreviewProps = { reducedMotion: boolean };

function entrance(reducedMotion: boolean, delay: number) {
  return {
    initial: reducedMotion ? false as const : { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0 },
    transition: { delay: reducedMotion ? 0 : delay, duration: reducedMotion ? 0 : 0.5, ease: EASE },
  };
}

function ToolsFrame({ active, title, icon: Icon, reducedMotion, children }: PreviewProps & {
  active: "projects" | "settings";
  title: string;
  icon: LucideIcon;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <motion.figure {...entrance(reducedMotion, 0.08)} className="workspace-overview-preview workspace-tools-demo">
      <figcaption className="mb-2.5 flex items-center justify-end gap-2 text-xs font-medium text-neutral-400">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-neutral-400" />
        {t("onboarding.lesson.illustrativeExample")}
      </figcaption>
      <div aria-hidden="true" className="workspace-overview-window">
        <div className="workspace-overview-titlebar">
          <span className="flex items-center gap-2">
            <img src={contextforgeMarkWhite} alt="" className="size-5 object-contain" draggable={false} />
            <span className="cf-brand-font text-xs font-semibold text-white">{appMeta.name}</span>
          </span>
          <span className="workspace-overview-titlebar-location">{t(`nav.${active}`)}{active === "projects" && " › " + PROJECT}</span>
        </div>
        <div className="workspace-overview-shell">
          <aside className="workspace-overview-sidebar">
            {NAVIGATION.map(({ id, icon: NavIcon }) => (
              <div key={id} data-current={id === active} className="workspace-overview-nav-item">
                <NavIcon size={15} strokeWidth={1.7} className="shrink-0" />
                <span>{t(`nav.${id}`)}</span>
              </div>
            ))}
          </aside>
          <div className="workspace-overview-main workflow-demo-main">
            <div className="workspace-overview-main-header">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="workspace-overview-row-icon"><Icon size={17} strokeWidth={1.7} /></span>
                <h2 className="workspace-overview-title">{title}</h2>
              </div>
              {active === "projects" && <span className="workspace-overview-tag">{PROJECT}</span>}
            </div>
            {children}
          </div>
        </div>
      </div>
    </motion.figure>
  );
}

function LocalChangesTabs({ review = false }: { review?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="workflow-demo-tabs">
      <span data-current={!review}><GitBranch size={13} />{t(`${DETAILS}.localTabs.workingTree`)}</span>
      <span data-current={review}><GitCompareArrows size={13} />{t(`${DETAILS}.localTabs.review`)}</span>
    </div>
  );
}

function CapabilityNotice({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="workspace-tools-notice" data-demo-limited>
      <LockKeyhole size={14} className="mt-0.5 shrink-0" />
      <div>
        <p className="font-semibold text-neutral-100">{title}</p>
        <p className="workflow-demo-note mt-0.5">{detail}</p>
      </div>
    </div>
  );
}

export function LocalChangesOnboardingPreview({ reducedMotion }: PreviewProps) {
  const { t } = useTranslation();
  return (
    <ToolsFrame active="projects" title={t(`${DETAILS}.tabs.changes`)} icon={GitBranch} reducedMotion={reducedMotion}>
      <LocalChangesTabs />
      <section className="workflow-demo-panel">
        <div className="workflow-demo-panel-heading">
          <h3>{t(`${DETAILS}.gitStatus.title`)}</h3>
          <span className="workflow-demo-role">{t("localTaskPack.gitHeadMetadataOnly")}</span>
        </div>
        <div className="workspace-tools-branch">
          <GitBranch size={14} />
          <span>{t(`${COPY}.branch`)}</span>
          <code>{BRANCH}</code>
        </div>
      </section>
      <CapabilityNotice title={t("localTaskPack.gitRestricted")} detail={t(`${COPY}.headOnly`)} />
      <section className="workflow-demo-panel">
        <div className="workflow-demo-panel-heading">
          <h3>{t(`${DETAILS}.gitStatus.changedFiles`)}</h3>
          <span className="workflow-demo-role">{t(`${COPY}.sampleData`)}</span>
        </div>
        <ul className="workspace-tools-files">
          {EXAMPLE_FILES.map(({ path, scope, status }, index) => (
            <motion.li key={path} {...entrance(reducedMotion, 0.32 + index * 0.24)} data-demo-reveal>
              <FileText size={14} />
              <code>{path}</code>
              <span className="workflow-demo-note">{t(`${DIFF}.status.${status}`)}</span>
              <span className="workflow-demo-role">{t(`${DETAILS}.gitStatus.${scope}`)}</span>
            </motion.li>
          ))}
        </ul>
      </section>
    </ToolsFrame>
  );
}

function Counter({ progress, value, prefix }: { progress: MotionValue<number>; value: number; prefix: string }) {
  const count = useTransform(progress, (next) => Math.round(next * value));
  return <span data-demo-metric>{prefix}<motion.span>{count}</motion.span></span>;
}

export function DiffReviewOnboardingPreview({ reducedMotion }: PreviewProps) {
  const { t } = useTranslation();
  const progress = useMotionValue(reducedMotion ? 1 : 0);

  useEffect(() => {
    if (reducedMotion) {
      progress.set(1);
      return;
    }
    const counting = animate(progress, 1, { delay: 0.42, duration: 0.9, ease: EASE });
    return () => counting.stop();
  }, [progress, reducedMotion]);

  return (
    <ToolsFrame active="projects" title={t(`${DIFF}.title`)} icon={GitCompareArrows} reducedMotion={reducedMotion}>
      <LocalChangesTabs review />
      <CapabilityNotice title={t(`${DIFF}.unavailable`)} detail={t(`${COPY}.diffUnavailable`)} />
      <section className="workflow-demo-panel">
        <div className="workflow-demo-panel-heading">
          <h3>Diff Review Lite</h3>
          <span className="workflow-demo-role">{t(`${COPY}.sampleData`)}</span>
        </div>
        <div className="workspace-tools-metrics">
          {METRICS.map(({ id, value, prefix }) => (
            <div key={id} className="workspace-overview-metric">
              <span className="workspace-overview-metric-label">{t(`${DIFF}.metrics.${id}`)}</span>
              <span className="workspace-overview-metric-value"><Counter progress={progress} value={value} prefix={prefix} /></span>
            </div>
          ))}
        </div>
        <h3>{t(`${DIFF}.reviewSignals`)}</h3>
        <ul className="workspace-tools-signals">
          {DIFF_SIGNALS.map((id, index) => (
            <motion.li key={id} {...entrance(reducedMotion, 0.96 + index * 0.18)} data-demo-reveal>
              <AlertCircle size={14} className="mt-0.5 shrink-0" />
              <div>
                <p className="font-medium text-neutral-100">{t(`${DIFF}.signals.${id}`)}</p>
                <p className="workflow-demo-note">{t(`${COPY}.signals.${id}`)}</p>
              </div>
            </motion.li>
          ))}
        </ul>
        <p className="workflow-demo-note">{t(`${COPY}.metadataOnly`)}</p>
      </section>
    </ToolsFrame>
  );
}

function SettingsSection({ icon: Icon, title, index, reducedMotion, children }: PreviewProps & {
  icon: LucideIcon;
  title: string;
  index: number;
  children: ReactNode;
}) {
  return (
    <motion.section {...entrance(reducedMotion, 0.13 + index * 0.1)} className="workflow-demo-panel workspace-tools-setting" data-demo-reveal>
      {!reducedMotion && (
        <motion.span
          className="workspace-tools-highlight"
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 1, 0] }}
          transition={{ delay: 0.5 + index * 0.32, duration: 0.64, ease: "easeInOut" }}
          data-demo-highlight
        />
      )}
      <h3><Icon size={15} />{title}</h3>
      {children}
    </motion.section>
  );
}

export function SettingsOnboardingPreview({ reducedMotion }: PreviewProps) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage === "ru" ? "Russian" : "English";

  return (
    <ToolsFrame active="settings" title={t("settings.workspaceTitle")} icon={Settings} reducedMotion={reducedMotion}>
      <div className="workspace-tools-settings-grid">
        <SettingsSection icon={Languages} title={t("settings.languageTitle")} index={0} reducedMotion={reducedMotion}>
          <div className="workflow-demo-tabs">
            {["System", "English", "Russian"].map((id) => (
              <span key={id} data-current={id === language}>{t(`settings.language${id}`)}</span>
            ))}
          </div>
        </SettingsSection>
        <SettingsSection icon={SlidersHorizontal} title={t("settings.generation")} index={1} reducedMotion={reducedMotion}>
          <dl className="workspace-tools-setting-values">
            <div><dt>{t("settings.defaultTargetTool")}</dt><dd>Codex</dd></div>
            <div><dt>{t("settings.defaultTaskType")}</dt><dd>{t("settings.taskType.backend.label")}</dd></div>
            <div><dt>{t("settings.generationMode")}</dt><dd><LockKeyhole size={12} />{t("settings.template")}</dd></div>
          </dl>
        </SettingsSection>
        <SettingsSection icon={Folder} title={t("settings.composer")} index={2} reducedMotion={reducedMotion}>
          <dl className="workspace-tools-setting-values">
            <div><dt>{t("settings.contextBlockingMode")}</dt><dd>{t("settings.contextQualityBalanced")}</dd></div>
          </dl>
          <span className="workflow-demo-note">{t("settings.fileCandidateLimits")}</span>
        </SettingsSection>
        <SettingsSection icon={ShieldCheck} title={t("settings.privacy")} index={3} reducedMotion={reducedMotion}>
          <p className="workflow-demo-note" data-demo-planned>{t(`${COPY}.privacyPlanned`)}</p>
        </SettingsSection>
        <SettingsSection icon={Database} title={t("settings.storage")} index={4} reducedMotion={reducedMotion}>
          <div className="workflow-demo-panel-heading"><strong>SQLite</strong><span className="workflow-demo-role">{t("storageSettings.views.overview.label")}</span></div>
          <p className="workflow-demo-note">{t("settings.managedStorageDesc")}</p>
        </SettingsSection>
      </div>
    </ToolsFrame>
  );
}
