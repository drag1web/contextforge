import { animate, motion } from "framer-motion";
import {
  Archive, Bot, Check, CheckCircle2, Copy, Download, FileText, Folder,
  ListChecks, Plus, Save, Search, Settings2, ShieldCheck, Sparkles, type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import contextforgeMarkWhite from "../../assets/brand/contextforge-mark-white.png";
import { appMeta } from "../../config/appMeta";
import { AiToolLogo } from "../ai/AiToolLogo";
import { TARGET_TOOL_OPTIONS } from "../ai/aiToolOptions";
import "./WorkspaceOverviewPreview.css";
import "./WorkflowOnboardingPreviews.css";

const PROJECT = "relay-api";
const COPY = "onboarding.workflow";
const BUILDER = "taskPackBuilder.workspace";
const COMPOSER = "contextComposerPage";
const EASE = [0.22, 1, 0.36, 1] as const;

const FILES = [
  { id: "handler", path: "src/http/error-handler.ts", role: "change" },
  { id: "routes", path: "src/routes/jobs.ts", role: "inspect" },
  { id: "tests", path: "tests/relay.test.ts", role: "inspect" },
] as const;

const SNIPPET = [
  "const payload = { message };",
  "return res",
  "  .status(status)",
  "  .json(payload);",
];

const SIDEBAR = [
  { id: "projects", icon: Folder },
  { id: "agents", icon: Bot },
  { id: "context", icon: Sparkles },
  { id: "taskPacks", icon: Archive },
] as const;

const BUILDER_TABS = [
  { id: "task", icon: Sparkles },
  { id: "recipe", icon: Settings2 },
  { id: "rules", icon: ShieldCheck },
  { id: "acceptance", icon: CheckCircle2 },
  { id: "context", icon: Search },
] as const;

type PreviewProps = { reducedMotion: boolean };

function entrance(reducedMotion: boolean, delay: number, distance = 6) {
  return {
    initial: reducedMotion ? false as const : { opacity: 0, y: distance },
    animate: { opacity: 1, y: 0 },
    transition: { delay: reducedMotion ? 0 : delay, duration: reducedMotion ? 0 : 0.52, ease: EASE },
  };
}

function WorkflowFrame({ active, location, reducedMotion, children }: PreviewProps & {
  active: "agents" | "context" | "taskPacks";
  location: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <motion.figure {...entrance(reducedMotion, 0.08, 8)} className="workspace-overview-preview workflow-demo">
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
            {SIDEBAR.map(({ id, icon: Icon }) => (
              <div key={id} data-current={id === active} className="workspace-overview-nav-item">
                <Icon size={15} strokeWidth={1.7} className="shrink-0" />
                <span>{t(`nav.${id}`)}</span>
              </div>
            ))}
          </aside>
          <div className="workspace-overview-main workflow-demo-main">{children}</div>
        </div>
      </div>
    </motion.figure>
  );
}

function DemoHeader({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="workspace-overview-main-header">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="workspace-overview-row-icon"><Icon size={17} strokeWidth={1.7} /></span>
        <h2 className="workspace-overview-title">{title}</h2>
      </div>
      {children || <span className="workspace-overview-tag">{PROJECT}</span>}
    </div>
  );
}

function Choice({ children, delay, reducedMotion }: PreviewProps & { children: ReactNode; delay?: number }) {
  const chosen = delay !== undefined;
  return (
    <motion.span
      className="workflow-demo-choice"
      initial={chosen && !reducedMotion ? { borderColor: "#2a2a2a", backgroundColor: "#121212" } : false}
      animate={chosen ? { borderColor: "#858585", backgroundColor: "#282828" } : undefined}
      transition={{ delay: reducedMotion ? 0 : delay, duration: reducedMotion ? 0 : 0.32, ease: EASE }}
    >
      {children}
      {chosen && (
        <motion.span className="workflow-demo-choice-mark" {...entrance(reducedMotion, delay, 0)} data-demo-reveal>
          <Check size={14} strokeWidth={2} />
        </motion.span>
      )}
    </motion.span>
  );
}

export function AgentsWorkflowPreview({ reducedMotion }: PreviewProps) {
  const { t } = useTranslation();
  const backend = t(`${BUILDER}.taskTypes.backend.label`);

  return (
    <WorkflowFrame active="agents" location={t("onboarding.preview.agentsAndTemplates")} reducedMotion={reducedMotion}>
      <DemoHeader icon={Settings2} title={t(`${BUILDER}.recipeModal.sectionTitle`)} />

      <section className="workflow-demo-panel">
        <h3>{t(`${BUILDER}.recipe.targetTool`)}</h3>
        <div className="workflow-demo-agent-rail">
          {TARGET_TOOL_OPTIONS.map(({ value, label }) => (
            <Choice key={value} delay={value === "codex" ? 0.52 : undefined} reducedMotion={reducedMotion}>
              <AiToolLogo tool={value} tone="monochrome" size="sm" />
              <span>{value === "generic" ? t("onboarding.personalization.universal") : label}</span>
            </Choice>
          ))}
        </div>
      </section>

      <div className="workflow-demo-two-columns">
        <section className="workflow-demo-panel">
          <h3>{t(`${BUILDER}.recipe.promptTemplate`)}</h3>
          <div className="workflow-demo-options">
            <Choice delay={1.07} reducedMotion={reducedMotion}>
              <FileText size={15} />Codex · {backend}
            </Choice>
            <Choice reducedMotion={reducedMotion}>
              <FileText size={15} />Codex · {t(`${BUILDER}.taskTypes.general.label`)}
            </Choice>
          </div>
        </section>
        <section className="workflow-demo-panel">
          <h3>{t(`${BUILDER}.recipe.ruleProfile`)}</h3>
          <div className="workflow-demo-options">
            <Choice delay={1.42} reducedMotion={reducedMotion}>
              <ShieldCheck size={15} />{t(`${COPY}.backendProfile`)}
            </Choice>
            <p className="workflow-demo-note">{t(`${BUILDER}.recipe.enabledRules`, { count: 7 })}</p>
          </div>
        </section>
      </div>

      <motion.div className="workflow-demo-context-note" {...entrance(reducedMotion, 1.54)}>
        <FileText size={15} />
        <span>{t(`${COPY}.title`)}</span>
        <span className="workflow-demo-note">{PROJECT} · Codex</span>
      </motion.div>
    </WorkflowFrame>
  );
}

function TypedTask({ text, reducedMotion }: PreviewProps & { text: string }) {
  const [length, setLength] = useState(reducedMotion ? text.length : 0);

  useEffect(() => {
    if (reducedMotion) return;
    const typing = animate(0, text.length, {
      delay: 0.28,
      duration: 1.6,
      ease: "linear",
      onUpdate: (value) => setLength(Math.floor(value)),
      onComplete: () => setLength(text.length),
    });
    return () => typing.stop();
  }, [reducedMotion, text]);

  const visible = reducedMotion ? text : text.slice(0, length);

  return (
    <div className="workflow-demo-typing">
      <p className="invisible">{text}</p>
      <p data-demo-typed>
        {visible}
        {visible.length < text.length && <span className="workflow-demo-caret" />}
      </p>
    </div>
  );
}

export function TaskBuilderWorkflowPreview({ reducedMotion }: PreviewProps) {
  const { t } = useTranslation();
  const task = t(`${COPY}.task`);
  const sections = [
    { id: "recipe", icon: Settings2, text: "Codex · " + t(`${BUILDER}.taskTypes.backend.label`) },
    { id: "rules", icon: ShieldCheck, text: t(`${BUILDER}.sections.enabledCount`, { count: 7 }), detail: t(`${COPY}.rule`) },
    { id: "acceptance", icon: ListChecks, text: t(`${BUILDER}.sections.checksCount`, { count: 4 }), detail: t(`${COPY}.criteria`) },
    { id: "context", icon: Search, text: t(`${BUILDER}.sections.notAnalyzed`) },
  ];

  return (
    <WorkflowFrame active="context" location={t("nav.context")} reducedMotion={reducedMotion}>
      <DemoHeader icon={Sparkles} title={t("taskPackBuilder.title")} />
      <div className="workflow-demo-tabs">
        {BUILDER_TABS.map(({ id, icon: Icon }) => (
          <span key={id} data-current={id === "task"}><Icon size={13} />{t(`${BUILDER}.sections.${id}`)}</span>
        ))}
      </div>

      <div className="workflow-demo-two-columns workflow-demo-builder">
        <section className="workflow-demo-panel workflow-demo-editor">
          <h3>{t(`${BUILDER}.task.briefTitle`)}</h3>
          <div className="workflow-demo-editor-body">
            <strong>{t(`${COPY}.title`)}</strong>
            <TypedTask text={task} reducedMotion={reducedMotion} />
          </div>
        </section>

        <motion.aside className="workflow-demo-panel" {...entrance(reducedMotion, 0.95)} data-demo-reveal>
          <h3>{t(`${BUILDER}.task.setupTitle`)}</h3>
          <dl className="workflow-demo-status-list">
            {sections.map(({ id, icon: Icon, text, detail }, index) => (
              <motion.div {...entrance(reducedMotion, 1.1 + index * 0.12)} key={id}>
                <dt><Icon size={13} />{t(`${BUILDER}.sections.${id}`)}</dt>
                <dd>{text}</dd>
                {detail && <dd className="basis-full">{detail}</dd>}
              </motion.div>
            ))}
          </dl>
        </motion.aside>
      </div>

      <motion.div className="workflow-demo-footer" {...entrance(reducedMotion, 1.75)} data-demo-reveal>
        <span className="workflow-demo-note">{t(`${BUILDER}.task.characters`, { count: task.length })}</span>
        <span className="workflow-demo-control workflow-demo-primary"><Sparkles size={14} />{t("taskPackBuilder.analyzeContext")}</span>
      </motion.div>
    </WorkflowFrame>
  );
}

export function ContextReviewWorkflowPreview({ reducedMotion }: PreviewProps) {
  const { t } = useTranslation();
  return (
    <WorkflowFrame active="context" location={t(`${COMPOSER}.header.badge`)} reducedMotion={reducedMotion}>
      <DemoHeader icon={ListChecks} title={t(`${COMPOSER}.header.title`)} />
      <div className="workflow-demo-tabs">
        {["files", "snippets", "review"].map((id) => (
          <span key={id} data-current={id === "files"}>{t(`${COMPOSER}.workspace.${id}`)}</span>
        ))}
      </div>

      <div className="workflow-demo-two-columns workflow-demo-review">
        <section className="workflow-demo-panel">
          <div className="workflow-demo-panel-heading">
            <h3>{t(`${COMPOSER}.workspace.fileCount`, { count: FILES.length })}</h3>
            <span className="workflow-demo-control"><Plus size={13} />{t(`${COMPOSER}.candidates.addFile`)}</span>
          </div>
          <ul className="workflow-demo-file-list">
            {FILES.map(({ id, path, role }, index) => (
              <motion.li key={id} {...entrance(reducedMotion, 0.28 + index * 0.21)} data-demo-reveal>
                <CheckCircle2 size={14} />
                <div className="min-w-0 space-y-1">
                  <div className="workflow-demo-file-heading">
                    <code>{path}</code>
                    <span className="workflow-demo-role" data-change={role === "change"}>{t(`${COPY}.roles.${role}`)}</span>
                  </div>
                  <motion.p className="workflow-demo-note" {...entrance(reducedMotion, 0.53 + index * 0.21)}>
                    {t(`${COPY}.reasons.${id}`)}
                  </motion.p>
                </div>
              </motion.li>
            ))}
          </ul>
        </section>

        <motion.section className="workflow-demo-panel" {...entrance(reducedMotion, 0.95)} data-demo-reveal>
          <h3>{t(`${COMPOSER}.snippets.kicker`)}</h3>
          <div className="workflow-demo-code">
            <code>{FILES[0].path}</code>
            <pre>{SNIPPET.join("\n")}</pre>
          </div>
          <p className="workflow-demo-note">{t(`${COPY}.reviewNote`)}</p>
        </motion.section>
      </div>
    </WorkflowFrame>
  );
}

export function TaskPacksWorkflowPreview({ reducedMotion }: PreviewProps) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(false);
  const isSaved = reducedMotion || saved;
  const sections = [
    { id: "task", title: t(`${BUILDER}.sections.task`), body: t(`${COPY}.brief`) },
    { id: "context", title: t(`${BUILDER}.sections.context`), body: FILES.map(({ path }) => <code className="block" key={path}>{path}</code>) },
    { id: "rules", title: t(`${BUILDER}.sections.rules`), body: t(`${COPY}.rule`) },
    { id: "limits", title: t(`${COPY}.limitsLabel`), body: t(`${COPY}.limits`) },
    { id: "acceptance", title: t(`${COPY}.criteriaLabel`), body: t(`${COPY}.criteria`) },
  ];

  return (
    <WorkflowFrame active="taskPacks" location={t("nav.taskPacks")} reducedMotion={reducedMotion}>
      <DemoHeader icon={Archive} title={t("nav.taskPacks")} />
      <div className="workflow-demo-two-columns workflow-demo-packs">
        <motion.section className="workflow-demo-panel workflow-demo-document" {...entrance(reducedMotion, 0.22)} data-demo-reveal>
          <div className="workflow-demo-panel-heading">
            <h3>{t(`${COPY}.title`)}</h3>
            <span className="workflow-demo-role">Markdown</span>
          </div>
          <dl>
            {sections.map(({ id, title, body }) => (
              <div key={id}>
                <dt>{title}</dt>
                <dd className="workflow-demo-note">{body}</dd>
              </div>
            ))}
          </dl>
          <div className="workflow-demo-actions" data-demo-saved={isSaved}>
            {isSaved ? (
              <>
                <span className="workflow-demo-control"><Copy size={12} />{t("taskPacksPage.copyPrompt")}</span>
                <span className="workflow-demo-control"><Download size={12} />{t("taskPacksPage.exportMarkdown")} / TXT</span>
              </>
            ) : (
              <span className="workflow-demo-control workflow-demo-primary"><Save size={13} />{t("localTaskPack.confirm")}</span>
            )}
          </div>
        </motion.section>

        <section className="workflow-demo-panel workflow-demo-library">
          <h3>{t(`${COPY}.library`)}</h3>
          <div className="workflow-demo-search"><Search size={13} />{t("taskPacksPage.searchPlaceholder")}</div>
          <motion.article
            {...entrance(reducedMotion, 1.1)}
            onAnimationComplete={reducedMotion ? undefined : () => setSaved(true)}
            className="workflow-demo-library-entry"
            data-demo-reveal
          >
            <div className="workflow-demo-library-title">
              <FileText size={15} />
              <div className="min-w-0">
                <p className="font-semibold text-white">{t(`${COPY}.title`)}</p>
                <p className="workflow-demo-note">{PROJECT} · Codex</p>
              </div>
            </div>
            <span className="workflow-demo-role"><Check size={11} />{t("localTaskPack.savedLabel")}</span>
            <span className="workflow-demo-control workflow-demo-primary">{t("localTaskPack.open")}</span>
          </motion.article>
        </section>
      </div>
    </WorkflowFrame>
  );
}
