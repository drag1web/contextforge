import {
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Copy,
  ExternalLink,
  FileCode2,
  FolderGit2,
  GitBranch,
  Github,
  Inbox,
  KeyRound,
  Link2,
  ListChecks,
  Loader2,
  LockKeyhole,
  MessageSquareText,
  RefreshCw,
  Search,
  ShieldCheck,
  TerminalSquare,
  Unlink2,
  UserRound,
} from "lucide-react";
import { siGithub } from "simple-icons/icons";

import { useGitHubRepository } from "../hooks/useGitHubRepository";
import { useGitHubAuthentication } from "../hooks/useGitHubAuthentication";
import { WorkspacePageHeader } from "../components/layout/WorkspacePageHeader";
import { Button } from "../components/ui/Button";
import { CustomSelect, type SelectOption } from "../components/ui/CustomSelect";
import { HorizontalSlidingSelector } from "../components/ui/SlidingSelectors";
import type { DesktopGitHubIssue, DesktopGitHubIssueDraft, DesktopGitHubIssueState } from "../../../../../packages/shared/src/desktopGitHubIssues.js";
import { useGitHubIssues } from "../hooks/useGitHubIssues";
import type { Project } from "../types";

type GitHubTab = "overview" | "repository" | "issues" | "security";
type NoticeTone = "neutral" | "success" | "warning" | "danger";

const CONTENT_TRANSITION = {
  duration: 0.22,
  ease: [0.16, 1, 0.3, 1],
} as const;

function inferTaskTypeFromIssue(issue: DesktopGitHubIssue) {
  const searchable = [
    issue.title,
    issue.body ?? "",
    issue.labels.join(" "),
  ]
    .join(" ")
    .toLowerCase();

  if (/bug|fix|error|crash|broken|ошиб|баг|фикс/.test(searchable)) {
    return "bugfix";
  }

  if (
    /ui|ux|design|layout|style|css|front|visual|дизайн|интерфейс/.test(
      searchable,
    )
  ) {
    return "ui";
  }

  if (/api|backend|server|database|db|auth|route|endpoint/.test(searchable)) {
    return "backend";
  }

  if (/test|coverage|spec|unit|e2e/.test(searchable)) {
    return "tests";
  }

  if (/docs|readme|documentation|doc/.test(searchable)) {
    return "docs";
  }

  return "general";
}

function formatDateTime(
  value: string | null,
  fallback: string,
  locale: string,
) {
  if (!value) {
    return fallback;
  }

  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function GitHubBrandLogo({ contrast = false }: { contrast?: boolean }) {
  return (
    <span
      className={[
        "grid size-9 shrink-0 place-items-center rounded-2xl border",
        contrast
          ? "border-black/10 bg-black/5 text-black"
          : "border-neutral-800 bg-neutral-950 text-neutral-100",
      ].join(" ")}
      title={siGithub.title}
    >
      <svg viewBox="0 0 24 24" className="size-5" aria-hidden="true">
        <path fill="currentColor" d={siGithub.path} />
      </svg>
    </span>
  );
}

function SkeletonLine({ className = "" }: { className?: string }) {
  return (
    <span
      className={`block animate-pulse rounded-full bg-white/[0.075] ${className}`}
    />
  );
}

function GitHubWorkspaceSkeleton() {
  return (
    <section className="space-y-4 p-6">
      <article className="rounded-[1.75rem] border border-neutral-900 bg-black/25 p-5">
        <div className="flex flex-wrap items-center justify-between gap-5">
          <div className="flex min-w-0 items-start gap-3">
            <SkeletonLine className="size-10 shrink-0 rounded-2xl" />
            <div className="min-w-0">
              <SkeletonLine className="h-3 w-36" />
              <SkeletonLine className="mt-3 h-7 w-64" />
              <SkeletonLine className="mt-3 h-4 w-[min(620px,74vw)]" />
            </div>
          </div>
          <div className="grid w-full grid-cols-3 overflow-hidden rounded-2xl border border-neutral-900 xl:w-[430px]">
            <SkeletonLine className="h-[66px] rounded-none" />
            <SkeletonLine className="h-[66px] rounded-none" />
            <SkeletonLine className="h-[66px] rounded-none" />
          </div>
        </div>
      </article>

      <article className="rounded-2xl border border-neutral-900 bg-black/35 p-1">
        <div className="grid grid-cols-4 gap-1">
          <SkeletonLine className="h-12 rounded-[0.95rem]" />
          <SkeletonLine className="h-12 rounded-[0.95rem]" />
          <SkeletonLine className="h-12 rounded-[0.95rem]" />
          <SkeletonLine className="h-12 rounded-[0.95rem]" />
        </div>
      </article>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <article className="rounded-[1.5rem] border border-neutral-900 bg-black/25 p-5">
          <div className="flex items-start gap-3">
            <SkeletonLine className="size-9 shrink-0 rounded-2xl" />
            <div className="min-w-0 flex-1">
              <SkeletonLine className="h-3 w-32" />
              <SkeletonLine className="mt-3 h-7 w-52" />
            </div>
          </div>
          <SkeletonLine className="mt-4 h-4 w-[min(680px,90%)]" />
          <div className="mt-5 grid gap-3 md:grid-cols-3">
            <SkeletonLine className="h-28 rounded-2xl" />
            <SkeletonLine className="h-28 rounded-2xl" />
            <SkeletonLine className="h-28 rounded-2xl" />
          </div>
        </article>
        <article className="rounded-[1.5rem] border border-neutral-900 bg-black/25 p-5">
          <SkeletonLine className="h-10 w-10 rounded-2xl" />
          <SkeletonLine className="mt-5 h-6 w-44" />
          <SkeletonLine className="mt-3 h-4 w-full" />
          <SkeletonLine className="mt-2 h-4 w-4/5" />
          <SkeletonLine className="mt-5 h-11 rounded-xl" />
        </article>
      </div>

      <SkeletonLine className="h-12 rounded-2xl" />

      <article className="rounded-[1.5rem] border border-neutral-900 bg-black/25 p-5">
        <SkeletonLine className="h-3 w-36" />
        <SkeletonLine className="mt-3 h-6 w-72" />
        <SkeletonLine className="mt-3 h-4 w-[min(760px,88%)]" />
        <div className="mt-5 grid gap-3 md:grid-cols-3">
          <SkeletonLine className="h-24 rounded-2xl" />
          <SkeletonLine className="h-24 rounded-2xl" />
          <SkeletonLine className="h-24 rounded-2xl" />
        </div>
      </article>
    </section>
  );
}

function StatusPill({
  tone = "neutral",
  icon,
  children,
}: {
  tone?: NoticeTone;
  icon?: ReactNode;
  children: ReactNode;
}) {
  const toneClass =
    tone === "success"
      ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
      : tone === "warning"
        ? "border-amber-400/25 bg-amber-400/10 text-amber-200"
        : tone === "danger"
          ? "border-red-400/25 bg-red-400/10 text-red-200"
          : "border-neutral-800 bg-neutral-950 text-neutral-400";

  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium ${toneClass}`}
    >
      {icon}
      {children}
    </span>
  );
}

function Notice({
  tone = "neutral",
  icon,
  title,
  children,
}: {
  tone?: NoticeTone;
  icon?: ReactNode;
  title?: string;
  children: ReactNode;
}) {
  const toneClass =
    tone === "success"
      ? "border-emerald-400/20 bg-emerald-400/[0.055] text-emerald-100"
      : tone === "warning"
        ? "border-amber-400/20 bg-amber-400/[0.055] text-amber-100/90"
        : tone === "danger"
          ? "border-red-400/20 bg-red-400/[0.055] text-red-100/90"
          : "border-neutral-900 bg-black/35 text-neutral-400";

  return (
    <div className={`rounded-2xl border p-4 ${toneClass}`}>
      <div className="flex items-start gap-3">
        {icon ? (
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl border border-current/15 bg-black/20">
            {icon}
          </span>
        ) : null}
        <div className="min-w-0">
          {title ? <p className="text-sm font-semibold text-white">{title}</p> : null}
          <div className={title ? "mt-1 text-sm leading-6" : "text-sm leading-6"}>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

function SmallMeta({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon?: ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-neutral-900 bg-black/35 p-4">
      <div className="flex items-center gap-2">
        {icon ? <span className="text-neutral-600">{icon}</span> : null}
        <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
          {label}
        </p>
      </div>
      <p className="mt-2 break-words text-sm font-medium text-neutral-200">
        {value}
      </p>
    </div>
  );
}

function SummaryMetric({
  label,
  value,
  title,
}: {
  label: string;
  value: string;
  title?: string;
}) {
  return (
    <div className="min-w-0 border-l border-neutral-900 px-4 first:border-l-0">
      <p className="cf-tech-label truncate text-[9px] uppercase text-neutral-700">
        {label}
      </p>
      <p
        className="mt-1 truncate text-sm font-semibold text-white"
        title={title ?? value}
      >
        {value}
      </p>
    </div>
  );
}

function StepCard({
  complete,
  current,
  icon,
  label,
  description,
}: {
  complete: boolean;
  current: boolean;
  icon: ReactNode;
  label: string;
  description: string;
}) {
  return (
    <div
      className={[
        "relative rounded-2xl border p-4 transition-colors",
        current
          ? "border-white/20 bg-white/[0.045]"
          : complete
            ? "border-emerald-400/15 bg-emerald-400/[0.035]"
            : "border-neutral-900 bg-black/35",
      ].join(" ")}
    >
      <div className="flex items-start gap-3">
        <span
          className={[
            "grid size-9 shrink-0 place-items-center rounded-xl border",
            complete
              ? "border-emerald-400/20 bg-emerald-400/10 text-emerald-200"
              : current
                ? "border-white/15 bg-white/[0.055] text-white"
                : "border-neutral-800 bg-neutral-950 text-neutral-600",
          ].join(" ")}
        >
          {complete ? <Check size={15} /> : icon}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white">{label}</p>
          <p className="mt-1 text-xs leading-5 text-neutral-500">
            {description}
          </p>
        </div>
      </div>
    </div>
  );
}

interface GitHubPageProps {
  onImportIssue: (project: Pick<Project, "id" | "name">, draft: DesktopGitHubIssueDraft) => boolean;
}

export function GitHubPage({ onImportIssue }: GitHubPageProps) {
  const { t, i18n } = useTranslation();
  const [activeTab, setActiveTab] = useState<GitHubTab>("overview");
  const auth = useGitHubAuthentication();
  const repository = useGitHubRepository();
  const { projects, selectedId: selectedProjectId, view: repoCandidate, action: repositoryAction } = repository;
  const repositoryBusy = Boolean(repositoryAction);
  const issuesAvailable = Boolean(window.contextforge?.githubIssues);
  const [manualOwner, setManualOwner] = useState("");
  const [manualRepo, setManualRepo] = useState("");
  const [authFeedback, setAuthFeedback] = useState<"copied" | "clipboardFailed" | "openFailed" | null>(null);
  const [issueState, setIssueState] = useState<DesktopGitHubIssueState>("open");
  const [issueSearch, setIssueSearch] = useState("");
  const [issueLabels, setIssueLabels] = useState("");
  const authState = auth.state?.state;
  const pairing = auth.pairing;
  const status = auth.state?.state === "connected" ? auth.state : null;
  const connected = status !== null;
  const authBusy = Boolean(auth.action);
  const canConnect = !authBusy && !auth.state?.hasCredential &&
    authState != null && !["starting", "connected", "pairing", "missing_configuration", "storage_unavailable", "unavailable"].includes(authState);
  const authSummary = authState === "missing_configuration" ? "githubWorkspace.summary.setup"
    : pairing || auth.action === "connect" ? "githubWorkspace.auth.summaryPairing"
      : authState === "network_error" ? "githubWorkspace.auth.summaryNetwork"
        : authState === "unavailable" || authState === "storage_unavailable" ? "githubWorkspace.auth.summaryUnavailable"
          : "githubWorkspace.status.disconnected";
  const authMessage = auth.action === "connect" ? t("githubWorkspace.auth.state.starting")
    : authFeedback ? t(`githubWorkspace.auth.feedback.${authFeedback}`)
    : pairing ? t(`githubWorkspace.auth.pairing.${pairing.note}`)
      : authState ? t(`githubWorkspace.auth.state.${authState}`) : null;
  const notChecked = t("githubWorkspace.common.notChecked");
  const dateLocale = i18n.resolvedLanguage?.startsWith("ru")
    ? "ru-RU"
    : "en-US";
  const expiresAtLabel = pairing
    ? formatDateTime(new Date(pairing.expiresAt).toISOString(), notChecked, dateLocale)
    : null;
  const scopesLabel = t(connected ? "githubWorkspace.auth.publicProfile" : "githubWorkspace.security.noScopes");
  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );
  const linkedRepository = repoCandidate?.linked ?? null;
  const issues = useGitHubIssues(activeTab === "issues" && selectedProjectId !== null && linkedRepository
    ? { projectId: selectedProjectId, owner: linkedRepository.owner, repo: linkedRepository.repo } : null,
    (projectId, draft) => selectedProject?.id === projectId && onImportIssue(selectedProject, draft));
  const { page: issuesResult, selectedIssue } = issues;
  const loadGitHubIssues = () => issues.load(issueState, 1, issueSearch, issueLabels);
  const projectOptions = useMemo<Array<SelectOption<string>>>(() => {
    if (projects.length === 0) {
      return [
        {
          value: "",
          label: t("githubWorkspace.repository.noProjects"),
          description: t("githubWorkspace.repository.noProjectsDescription"),
          icon: <FolderGit2 size={15} />,
          disabled: true,
        },
      ];
    }

    return projects.map((project) => ({
      value: String(project.id),
      label: project.name,
      icon: <FolderGit2 size={15} />,
    }));
  }, [projects, t]);
  const originRepository = repoCandidate?.origin.kind === "github" ? repoCandidate.origin.repository : null;
  const detectedFullName = originRepository ? `${originRepository.owner}/${originRepository.repo}` : null;
  const showManualLink = selectedProjectId != null && !linkedRepository;
  const repoMessage = repository.failure ? t(`githubWorkspace.repositoryState.error.${repository.failure}`)
    : repositoryAction ? t("githubWorkspace.repositoryState.loading")
      : repository.completed === "unlink" ? t("githubWorkspace.messages.repositoryUnlinked")
        : linkedRepository ? t("githubWorkspace.messages.repositoryLinked", { name: linkedRepository.fullName })
          : detectedFullName ? t("githubWorkspace.messages.repositoryDetected", { name: detectedFullName })
            : selectedProjectId !== null ? t("githubWorkspace.repositoryState.unlinked") : null;
  const originLabel = detectedFullName ?? t(!repoCandidate ? "githubWorkspace.common.unknown"
    : repoCandidate.origin.kind === "missing" ? "githubWorkspace.repositoryState.originMissing"
      : repoCandidate.origin.kind === "unsupported" ? "githubWorkspace.repositoryState.originUnsupported"
        : `githubWorkspace.repositoryState.git.${repoCandidate.git}`);
  const branchLabel = repoCandidate?.currentBranch ?? t(repoCandidate?.detached ? "githubWorkspace.repositoryState.detached"
    : repoCandidate ? `githubWorkspace.repositoryState.git.${repoCandidate.git}` : "githubWorkspace.common.unknown");

  useEffect(() => {
    setManualOwner(originRepository?.owner ?? "");
    setManualRepo(originRepository?.repo ?? "");
  }, [selectedProjectId, originRepository?.owner, originRepository?.repo]);

  const tabs = useMemo(
    () => [
      {
        id: "overview" as const,
        label: t("githubWorkspace.tabs.overview"),
        icon: <Github size={15} />,
      },
      {
        id: "repository" as const,
        label: t("githubWorkspace.tabs.repository"),
        icon: <FolderGit2 size={15} />,
      },
      {
        id: "issues" as const,
        label: t("githubWorkspace.tabs.issues"),
        icon: <CircleDot size={15} />,
      },
      {
        id: "security" as const,
        label: t("githubWorkspace.tabs.security"),
        icon: <ShieldCheck size={15} />,
      },
    ],
    [t],
  );
  const activeTabIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === activeTab),
  );

  async function openAuthLink() {
    try {
      const opened = await (pairing ? auth.openDevice(pairing.sessionId) : auth.openProfile());
      setAuthFeedback(opened ? null : "openFailed");
    } catch { setAuthFeedback("openFailed"); }
  }

  async function copyGitHubCode() {
    if (!pairing) return;
    try {
      await navigator.clipboard.writeText(pairing.userCode);
      setAuthFeedback("copied");
    } catch { setAuthFeedback("clipboardFailed"); }
  }

  useEffect(() => setAuthFeedback(null), [authState, pairing?.note]);

  if (auth.state === null) return <GitHubWorkspaceSkeleton />;

  const accountValue = status ? `@${status.login}` : t(authSummary);
  const repositoryFullValue =
    linkedRepository?.fullName ??
    detectedFullName ??
    selectedProject?.name ??
    t("githubWorkspace.summary.notSelected");
  const repositoryValue =
    linkedRepository?.repo ??
    originRepository?.repo ??
    selectedProject?.name ??
    t("githubWorkspace.summary.notSelected");
  const issueValue = issuesAvailable && linkedRepository
    ? String(issuesResult?.issues.length ?? "—")
    : "—";

  const repositoryStepComplete = Boolean(selectedProjectId);
  const remoteStepComplete = Boolean(detectedFullName);
  const linkStepComplete = Boolean(linkedRepository);

  return (
    <section className="space-y-4 p-6">
      <WorkspacePageHeader
        headingLevel={1}
        icon={<GitHubBrandLogo />}
        eyebrow={t("githubWorkspace.eyebrow")}
        title={t("githubWorkspace.title")}
        description={t("githubWorkspace.description")}
        aside={
          <div className="grid w-full grid-cols-3 overflow-hidden rounded-2xl border border-neutral-900 bg-black/35 xl:w-[430px]">
            <SummaryMetric
              label={t("githubWorkspace.summary.account")}
              value={accountValue}
            />
            <SummaryMetric
              label={t("githubWorkspace.summary.repository")}
              value={repositoryValue}
              title={repositoryFullValue}
            />
            <SummaryMetric
              label={t("githubWorkspace.summary.issues")}
              value={issueValue}
            />
          </div>
        }
      />

      <HorizontalSlidingSelector
        items={tabs}
        activeIndex={activeTabIndex}
        getItemKey={(tab) => tab.id}
        onSelect={(tab) => setActiveTab(tab.id)}
        ariaLabel={t("githubWorkspace.tabs.ariaLabel")}
        className="min-h-14"
        itemClassName="px-3 py-3"
        renderItem={(tab, isActive) => (
          <span className="flex items-center justify-center gap-2 text-sm font-medium">
            {tab.icon}
            <span>{tab.label}</span>
            {tab.id === "issues" && issuesResult?.issues.length ? (
              <span
                className={[
                  "rounded-full px-2 py-0.5 text-[10px]",
                  isActive
                    ? "bg-black/10 text-black/70"
                    : "bg-white/[0.055] text-neutral-500",
                ].join(" ")}
              >
                {issuesResult.issues.length}
              </span>
            ) : null}
          </span>
        )}
      />

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={activeTab}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={CONTENT_TRANSITION}
          className="min-h-[360px] space-y-4"
        >
          {activeTab === "overview" ? (
            <>
              <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
                <article className="cf-card p-5">
                  <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0">
                      <div className="flex items-center gap-3">
                        <GitHubBrandLogo />
                        <div>
                          <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                            {t("githubWorkspace.overview.accountEyebrow")}
                          </p>
                          <h2 className="mt-1 text-xl font-semibold tracking-[-0.035em] text-white">
                            {connected
                              ? status?.login
                              : t("githubWorkspace.overview.connectTitle")}
                          </h2>
                        </div>
                      </div>
                      <p className="mt-4 max-w-2xl text-sm leading-6 text-neutral-500">
                        {connected
                          ? t("githubWorkspace.overview.connectedDescription")
                          : t("githubWorkspace.overview.connectDescription")}
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => { setAuthFeedback(null); void auth.refresh(); }}
                        disabled={authBusy || Boolean(pairing)}
                      >
                        {auth.action === "refresh" ? (
                          <Loader2 size={15} className="animate-spin" />
                        ) : (
                          <RefreshCw size={15} />
                        )}
                        {t("githubWorkspace.common.refresh")}
                      </Button>

                      {!connected ? (
                        <Button
                          type="button"
                          variant="primary"
                          onClick={() => void auth.connect()}
                          disabled={!canConnect}
                          className="disabled:pointer-events-none disabled:opacity-45"
                        >
                          {auth.action === "connect" ? (
                            <Loader2 size={15} className="animate-spin" />
                          ) : (
                            <Github size={15} />
                          )}
                          {t("githubWorkspace.common.connect")}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => void openAuthLink()}
                        >
                          <ExternalLink size={15} />
                          {t("githubWorkspace.common.openProfile")}
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="mt-5 grid gap-3 md:grid-cols-3">
                    <div className="rounded-2xl border border-neutral-900 bg-black/35 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <span className="grid size-9 place-items-center rounded-xl border border-neutral-800 bg-neutral-950 text-neutral-400">
                          <UserRound size={16} />
                        </span>
                        <StatusPill tone={connected ? "success" : "neutral"}>
                          {connected
                            ? t("githubWorkspace.status.connected")
                            : t("githubWorkspace.status.disconnected")}
                        </StatusPill>
                      </div>
                      <p className="mt-4 text-sm font-semibold text-white">
                        {t("githubWorkspace.overview.accountCard")}
                      </p>
                      <p className="mt-1 text-xs leading-5 text-neutral-500">
                        {connected
                          ? status?.login
                          : t("githubWorkspace.overview.accountCardEmpty")}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-neutral-900 bg-black/35 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <span className="grid size-9 place-items-center rounded-xl border border-neutral-800 bg-neutral-950 text-neutral-400">
                          <FolderGit2 size={16} />
                        </span>
                        <StatusPill tone={linkedRepository ? "success" : "neutral"}>
                          {linkedRepository
                            ? t("githubWorkspace.status.linked")
                            : t("githubWorkspace.status.notLinked")}
                        </StatusPill>
                      </div>
                      <p className="mt-4 text-sm font-semibold text-white">
                        {t("githubWorkspace.overview.repositoryCard")}
                      </p>
                      <p
                        className="mt-1 truncate text-xs leading-5 text-neutral-500"
                        title={repositoryFullValue}
                      >
                        {repositoryFullValue}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-neutral-900 bg-black/35 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <span className="grid size-9 place-items-center rounded-xl border border-neutral-800 bg-neutral-950 text-neutral-400">
                          <CircleDot size={16} />
                        </span>
                        <StatusPill tone="neutral">
                          {t("githubWorkspace.repositoryState.issuesUnavailableTitle")}
                        </StatusPill>
                      </div>
                      <p className="mt-4 text-sm font-semibold text-white">
                        {t("githubWorkspace.overview.issuesCard")}
                      </p>
                      <p className="mt-1 text-xs leading-5 text-neutral-500">
                        {t("githubWorkspace.repositoryState.issuesUnavailable")}
                      </p>
                    </div>
                  </div>
                </article>

                <aside className="cf-card p-5">
                  <div className="flex items-start justify-between gap-3">
                    <span className="grid size-10 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                      {connected ? (
                        <CheckCircle2 size={18} />
                      ) : (
                        <ChevronRight size={18} />
                      )}
                    </span>
                    <StatusPill
                      tone={
                        linkedRepository && issuesAvailable
                          ? "success"
                          : canConnect || pairing
                            ? "neutral"
                            : "warning"
                      }
                    >
                      {linkedRepository && issuesAvailable
                        ? t("githubWorkspace.overview.ready")
                        : t("githubWorkspace.overview.nextAction")}
                    </StatusPill>
                  </div>
                  <h2 className="mt-5 text-xl font-semibold tracking-[-0.035em] text-white">
                    {t(linkedRepository && issuesAvailable ? "githubWorkspace.overview.nextIssueTitle" : "githubWorkspace.overview.nextLinkTitle")}
                  </h2>
                  <p className="mt-2 text-sm leading-6 text-neutral-500">
                    {t(linkedRepository && issuesAvailable ? "githubWorkspace.overview.nextIssueDescription" : "githubWorkspace.overview.nextLinkDescription")}
                  </p>
                  <Button
                    type="button"
                    variant="primary"
                    className="mt-5 w-full"
                    onClick={() => setActiveTab(issuesAvailable && linkedRepository ? "issues" : "repository")}
                  >
                    {linkedRepository && issuesAvailable ? (
                      <CircleDot size={15} />
                    ) : (
                      <Link2 size={15} />
                    )}
                    {t(linkedRepository && issuesAvailable ? "githubWorkspace.common.openIssues" : "githubWorkspace.common.openRepository")}
                  </Button>
                </aside>
              </div>

              <AnimatePresence initial={false}>
                {authMessage ? (
                  <motion.div
                    key={authMessage}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -3 }}
                    transition={CONTENT_TRANSITION}
                    role="status"
                    className={[
                      "flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-xs",
                      connected
                        ? "border-emerald-400/15 bg-emerald-400/[0.035] text-emerald-100/80"
                        : canConnect || pairing
                          ? "border-neutral-900 bg-black/30 text-neutral-500"
                          : "border-amber-400/15 bg-amber-400/[0.035] text-amber-100/80",
                    ].join(" ")}
                  >
                    <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-current/15 bg-black/20">
                      {connected ? (
                        <CheckCircle2 size={14} />
                      ) : (
                        <Github size={14} />
                      )}
                    </span>
                    <p className="min-w-0">{authMessage}</p>
                  </motion.div>
                ) : null}
              </AnimatePresence>

              {authState === "missing_configuration" ? (
                <Notice
                  tone="warning"
                  icon={<AlertTriangle size={15} />}
                  title={t("githubWorkspace.overview.oauthMissingTitle")}
                >
                  <p>{t("githubWorkspace.overview.oauthMissingDescription")}</p>
                  <pre className="mt-3 overflow-x-auto rounded-xl border border-amber-300/15 bg-black/45 p-3 text-xs text-amber-100/80">
                    GITHUB_OAUTH_CLIENT_ID=your_client_id
                  </pre>
                </Notice>
              ) : null}

              {pairing ? (
                <article className="cf-card p-5">
                  <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                    <div>
                      <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                        {t("githubWorkspace.overview.pairingEyebrow")}
                      </p>
                      <p className="mt-3 font-mono text-3xl font-semibold tracking-[0.18em] text-white">
                        {pairing.userCode}
                      </p>
                      <p className="mt-2 text-xs leading-5 text-neutral-500">
                        {t("githubWorkspace.overview.pairingDescription", {
                          expires: expiresAtLabel,
                        })}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="secondary" onClick={copyGitHubCode}>
                        <Copy size={15} />
                        {t("githubWorkspace.common.copyCode")}
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        onClick={() => void openAuthLink()}
                      >
                        <ExternalLink size={15} />
                        {t("githubWorkspace.common.openGitHub")}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => void auth.poll(pairing.sessionId)}
                        disabled={authBusy}
                      >
                        {auth.action === "poll" ? (
                          <Loader2 size={15} className="animate-spin" />
                        ) : (
                          <RefreshCw size={15} />
                        )}
                        {t("githubWorkspace.common.checkNow")}
                      </Button>
                      <Button type="button" variant="secondary" disabled={auth.action === "cancel"}
                        onClick={() => void auth.cancel(pairing.sessionId)}>
                        {t("githubWorkspace.auth.cancel")}
                      </Button>
                    </div>
                  </div>
                </article>
              ) : null}

              <article className="cf-card p-5">
                <div className="flex items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                    <ShieldCheck size={18} />
                  </span>
                  <div>
                    <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                      {t("githubWorkspace.overview.localFirstEyebrow")}
                    </p>
                    <h2 className="mt-1 text-lg font-semibold text-white">
                      {t("githubWorkspace.overview.localFirstTitle")}
                    </h2>
                    <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-500">
                      {t("githubWorkspace.overview.localFirstDescription")}
                    </p>
                  </div>
                </div>
                <div className="mt-5 grid gap-3 md:grid-cols-3">
                  <SmallMeta
                    label={t("githubWorkspace.overview.tokenHandling")}
                    value={t("githubWorkspace.overview.tokenHandlingValue")}
                    icon={<KeyRound size={13} />}
                  />
                  <SmallMeta
                    label={t("githubWorkspace.overview.sourceHandling")}
                    value={t("githubWorkspace.overview.sourceHandlingValue")}
                    icon={<FolderGit2 size={13} />}
                  />
                  <SmallMeta
                    label={t("githubWorkspace.overview.scopes")}
                    value={scopesLabel}
                    icon={<ShieldCheck size={13} />}
                  />
                </div>
              </article>
            </>
          ) : null}

          {activeTab === "repository" ? (
            <>
              <article className="cf-card p-5">
                <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                      <FolderGit2 size={18} />
                    </span>
                    <div>
                      <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                        {t("githubWorkspace.repository.eyebrow")}
                      </p>
                      <h2 className="mt-1 text-xl font-semibold tracking-[-0.035em] text-white">
                        {t("githubWorkspace.repository.title")}
                      </h2>
                      <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-500">
                        {t("githubWorkspace.repository.description")}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void repository.reload()}
                      disabled={repositoryBusy}
                    >
                      {repositoryAction === "projects" ? (
                        <Loader2 size={15} className="animate-spin" />
                      ) : (
                        <RefreshCw size={15} />
                      )}
                      {t("githubWorkspace.repository.reloadProjects")}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void repository.run({ action: "inspect" })}
                      disabled={repositoryBusy || !selectedProjectId}
                    >
                      {repositoryAction === "inspect" ? (
                        <Loader2 size={15} className="animate-spin" />
                      ) : (
                        <GitBranch size={15} />
                      )}
                      {t("githubWorkspace.repository.detectRemote")}
                    </Button>
                  </div>
                </div>

                <div className="mt-5 grid gap-3 md:grid-cols-3">
                  <StepCard
                    complete={repositoryStepComplete}
                    current={!repositoryStepComplete}
                    icon={<FolderGit2 size={15} />}
                    label={t("githubWorkspace.repository.stepProject")}
                    description={t("githubWorkspace.repository.stepProjectDescription")}
                  />
                  <StepCard
                    complete={remoteStepComplete}
                    current={repositoryStepComplete && !remoteStepComplete}
                    icon={<GitBranch size={15} />}
                    label={t("githubWorkspace.repository.stepRemote")}
                    description={t("githubWorkspace.repository.stepRemoteDescription")}
                  />
                  <StepCard
                    complete={linkStepComplete}
                    current={remoteStepComplete && !linkStepComplete}
                    icon={<Link2 size={15} />}
                    label={t("githubWorkspace.repository.stepLink")}
                    description={t("githubWorkspace.repository.stepLinkDescription")}
                  />
                </div>
              </article>

              <div className="grid gap-4 xl:grid-cols-[minmax(0,0.95fr)_minmax(360px,0.72fr)]">
                <div className="space-y-4">
                  <article className="cf-card p-5">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                          {t("githubWorkspace.repository.localProject")}
                        </p>
                        <h3 className="mt-1 text-lg font-semibold text-white">
                          {t("githubWorkspace.repository.chooseProject")}
                        </h3>
                      </div>
                      <StatusPill tone={selectedProject ? "success" : "neutral"}>
                        {selectedProject
                          ? selectedProject.name
                          : t("githubWorkspace.status.notSelected")}
                      </StatusPill>
                    </div>
                    <div className="mt-4">
                      <CustomSelect
                        value={selectedProjectId ? String(selectedProjectId) : ""}
                        options={projectOptions}
                        onChange={value => repository.select(value ? Number(value) : null)}
                        placeholder={t("githubWorkspace.repository.chooseProjectPlaceholder")}
                        disabled={projects.length === 0}
                      />
                    </div>
                    <p className="mt-2 text-xs leading-5 text-neutral-600">
                      {t("githubWorkspace.repository.projectHint")}
                    </p>
                    <div className="mt-4 grid gap-3 md:grid-cols-2">
                      <SmallMeta
                        label={t("githubWorkspace.repository.currentBranch")}
                        value={branchLabel}
                        icon={<GitBranch size={13} />}
                      />
                      <SmallMeta
                        label={t("githubWorkspace.repository.originRemote")}
                        value={originLabel}
                        icon={<Link2 size={13} />}
                      />
                    </div>
                  </article>

                  {repoMessage ? (
                    <Notice
                      tone={repository.failure ? "warning" : linkedRepository && !repositoryBusy ? "success" : "neutral"}
                      icon={linkedRepository ? <CheckCircle2 size={15} /> : <GitBranch size={15} />}
                    >
                      {repoMessage}
                    </Notice>
                  ) : null}

                  {showManualLink ? (
                    <article className="cf-card p-5">
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex items-start gap-3">
                          <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                            <TerminalSquare size={18} />
                          </span>
                          <div>
                            <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                              {t("githubWorkspace.repository.manualFallback")}
                            </p>
                            <h3 className="mt-1 text-lg font-semibold text-white">
                              {t("githubWorkspace.repositoryState.manualTitle")}
                            </h3>
                            <p className="mt-2 max-w-2xl text-sm leading-6 text-neutral-500">
                              {t("githubWorkspace.repositoryState.manualDescription")}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="mt-4 grid gap-3 sm:grid-cols-2">
                        <label className="block">
                          <span className="cf-tech-label text-[10px] uppercase text-neutral-600">
                            {t("githubWorkspace.repository.owner")}
                          </span>
                          <input
                            value={manualOwner}
                            onChange={(event) => setManualOwner(event.target.value)}
                            aria-label={t("githubWorkspace.repository.owner")}
                            maxLength={39}
                            placeholder="owner"
                            className="mt-2 w-full rounded-xl border border-neutral-800 bg-neutral-950 px-3 py-2.5 text-sm text-white outline-none transition placeholder:text-neutral-700 focus:border-white/25"
                          />
                        </label>
                        <label className="block">
                          <span className="cf-tech-label text-[10px] uppercase text-neutral-600">
                            {t("githubWorkspace.repository.repositoryName")}
                          </span>
                          <input
                            value={manualRepo}
                            onChange={(event) => setManualRepo(event.target.value)}
                            aria-label={t("githubWorkspace.repository.repositoryName")}
                            maxLength={104}
                            placeholder="repository"
                            className="mt-2 w-full rounded-xl border border-neutral-800 bg-neutral-950 px-3 py-2.5 text-sm text-white outline-none transition placeholder:text-neutral-700 focus:border-white/25"
                          />
                        </label>
                      </div>

                      <div className="mt-4 flex flex-wrap gap-2">
                        <Button type="button" variant="secondary" disabled>
                          <GitBranch size={15} />
                          {t("githubWorkspace.repository.initGit")}
                        </Button>
                        <Button type="button" variant="secondary" disabled>
                          <Link2 size={15} />
                          {t("githubWorkspace.repository.setRemote")}
                        </Button>
                      </div>
                      <p className="mt-3 text-xs leading-5 text-neutral-500">{t("githubWorkspace.repositoryState.gitWriteUnavailable")}</p>
                    </article>
                  ) : null}
                </div>

                <aside className="cf-card p-5">
                  <div className="flex items-start justify-between gap-3">
                    <GitHubBrandLogo />
                    <StatusPill tone={linkedRepository ? "success" : "neutral"}>
                      {linkedRepository
                        ? t("githubWorkspace.status.linked")
                        : detectedFullName
                          ? t("githubWorkspace.status.detected")
                          : t("githubWorkspace.status.notLinked")}
                    </StatusPill>
                  </div>
                  <p className="cf-tech-label mt-5 text-[10px] uppercase text-neutral-600">
                    {t("githubWorkspace.repository.detectedRepository")}
                  </p>
                  <h3 className="mt-2 break-words text-xl font-semibold text-white">
                    {repoCandidate?.linked?.fullName ??
                      detectedFullName ??
                      t("githubWorkspace.repository.noRepository")}
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-neutral-500">
                    {repoCandidate?.linked
                      ? t("githubWorkspace.repository.linkedDescription")
                      : detectedFullName
                        ? t("githubWorkspace.repository.detectedDescription")
                        : t("githubWorkspace.repository.emptyDescription")}
                  </p>

                  <div className="mt-5 flex flex-wrap gap-2">
                    {!repoCandidate?.linked ? (
                      <Button
                        type="button"
                        variant="primary"
                        onClick={() => void repository.run({ action: "link_origin" })}
                        disabled={repositoryBusy || !originRepository}
                        className="disabled:pointer-events-none disabled:opacity-45"
                      >
                        {repositoryAction === "link_origin" ? (
                          <Loader2 size={15} className="animate-spin" />
                        ) : (
                          <Link2 size={15} />
                        )}
                        {t("githubWorkspace.repository.linkDetected")}
                      </Button>
                    ) : (
                      <>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => void repository.run({ action: "refresh" })}
                          disabled={repositoryBusy}
                        >
                          {repositoryAction === "refresh" ? (
                            <Loader2 size={15} className="animate-spin" />
                          ) : (
                            <RefreshCw size={15} />
                          )}
                          {t("githubWorkspace.repository.refreshMetadata")}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => void repository.run({ action: "unlink" })}
                          disabled={repositoryBusy}
                        >
                          {repositoryAction === "unlink" ? (
                            <Loader2 size={15} className="animate-spin" />
                          ) : (
                            <Unlink2 size={15} />
                          )}
                          {t("githubWorkspace.repository.unlink")}
                        </Button>
                      </>
                    )}

                    {linkedRepository ? (
                      <Button type="button" variant="secondary" disabled={repositoryBusy}
                        onClick={() => void repository.run({ action: "open" })}>
                        <ExternalLink size={15} />
                        {t("githubWorkspace.common.openRepository")}
                      </Button>
                    ) : null}
                  </div>

                  <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
                    <SmallMeta
                      label={t("githubWorkspace.repository.defaultBranch")}
                      value={repoCandidate?.linked?.defaultBranch ?? t("githubWorkspace.common.unknown")}
                    />
                    <SmallMeta
                      label={t("githubWorkspace.repository.visibility")}
                      value={linkedRepository ? t("githubWorkspace.repositoryState.public") : t("githubWorkspace.status.notLinked")}
                    />
                    <SmallMeta
                      label={t("githubWorkspace.repository.language")}
                      value={repoCandidate?.linked?.language ?? t("githubWorkspace.common.unknown")}
                    />
                    <SmallMeta
                      label={t("githubWorkspace.repository.lastChecked")}
                      value={formatDateTime(repoCandidate?.linked?.lastCheckedAt ?? null, notChecked, dateLocale)}
                    />
                  </div>

                  {showManualLink ? (
                    <div className="mt-5 rounded-2xl border border-neutral-900 bg-black/35 p-4">
                      <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                        {t("githubWorkspace.repository.manualFallback")}
                      </p>
                      <p className="mt-2 text-xs leading-5 text-neutral-500">
                        {t("githubWorkspace.repository.manualFallbackDescription")}
                      </p>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => void repository.run({ action: "link_manual", owner: manualOwner.trim(), repo: manualRepo.trim() })}
                        disabled={
                          repositoryBusy || !repoCandidate ||
                          !manualOwner.trim() ||
                          !manualRepo.trim()
                        }
                        className="mt-3 disabled:pointer-events-none disabled:opacity-45"
                      >
                        {repositoryAction === "link_manual" ? (
                          <Loader2 size={15} className="animate-spin" />
                        ) : (
                          <Link2 size={15} />
                        )}
                        {t("githubWorkspace.repository.linkManually")}
                      </Button>
                    </div>
                  ) : null}
                </aside>
              </div>
            </>
          ) : null}

          {activeTab === "issues" ? (
            <>
              {projects.length > 0 && (
                <article className="cf-card flex flex-wrap items-center justify-between gap-3 p-4">
                  <h3 className="text-sm font-semibold text-white">{t("githubWorkspace.repository.chooseProject")}</h3>
                  <CustomSelect className="max-w-xs" value={selectedProjectId ? String(selectedProjectId) : ""}
                    options={projectOptions} onChange={value => repository.select(value ? Number(value) : null)}
                    placeholder={t("githubWorkspace.repository.chooseProjectPlaceholder")} />
                </article>
              )}
              {!issuesAvailable || !linkedRepository ? (
                <article className="cf-card p-8 text-center">
                  <span className="mx-auto grid size-12 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-400">
                    <CircleDot size={20} />
                  </span>
                  <h2 className="mt-5 text-xl font-semibold text-white">
                    {t(repositoryBusy ? "githubWorkspace.repositoryState.loading" : repository.failure === "access_denied"
                      ? "githubWorkspace.issues.readRequiredTitle" : issuesAvailable
                      ? "githubWorkspace.issues.linkRequiredTitle" : "githubWorkspace.repositoryState.issuesUnavailableTitle")}
                  </h2>
                  <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-neutral-500">
                    {repository.failure === "access_denied" ? t("githubWorkspace.repositoryState.error.access_denied") : repositoryBusy
                      ? null : t(issuesAvailable ? "githubWorkspace.issues.linkRequiredDescription" : "githubWorkspace.issues.error.unavailable")}
                  </p>
                  <Button
                    type="button"
                    variant="primary"
                    className="mt-5"
                    onClick={() => setActiveTab("repository")}
                  >
                    <Link2 size={15} />
                    {t("githubWorkspace.common.openRepository")}
                  </Button>
                </article>
              ) : (
                <>
                  <article className="cf-card p-5">
                    <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                          <CircleDot size={18} />
                        </span>
                        <div>
                          <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                            {linkedRepository.fullName}
                          </p>
                          <h2 className="mt-1 text-xl font-semibold tracking-[-0.035em] text-white">
                            {t("githubWorkspace.issues.title")}
                          </h2>
                          <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-500">
                            {t("githubWorkspace.issues.description")}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={loadGitHubIssues}
                          disabled={Boolean(issues.action)}
                        >
                          {issues.action === "list" ? (
                            <Loader2 size={15} className="animate-spin" />
                          ) : (
                            <RefreshCw size={15} />
                          )}
                          {t("githubWorkspace.issues.refresh")}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => void issues.open()}
                          disabled={Boolean(issues.action)}
                        >
                          <ExternalLink size={15} />
                          {t("githubWorkspace.common.openGitHub")}
                        </Button>
                      </div>
                    </div>

                    <div className="mt-5 grid gap-3 lg:grid-cols-[190px_minmax(0,1fr)_minmax(220px,0.42fr)_auto]">
                      <CustomSelect
                        value={issueState}
                        options={[
                          {
                            value: "open",
                            label: t("githubWorkspace.issues.open"),
                            description: t("githubWorkspace.issues.openDescription"),
                            icon: <CircleDot size={15} />,
                          },
                          {
                            value: "closed",
                            label: t("githubWorkspace.issues.closed"),
                            description: t("githubWorkspace.issues.closedDescription"),
                            icon: <CheckCircle2 size={15} />,
                          },
                          {
                            value: "all",
                            label: t("githubWorkspace.issues.all"),
                            description: t("githubWorkspace.issues.allDescription"),
                            icon: <Inbox size={15} />,
                          },
                        ]}
                        onChange={(value) => setIssueState(value as DesktopGitHubIssueState)}
                      />
                      <label className="relative block">
                        <Search
                          size={15}
                          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-700"
                        />
                        <input
                          value={issueSearch}
                          maxLength={200}
                          onChange={(event) => setIssueSearch(event.target.value)}
                          placeholder={t("githubWorkspace.issues.searchPlaceholder")}
                          className="h-full min-h-11 w-full rounded-xl border border-neutral-800 bg-neutral-950 py-2.5 pl-9 pr-3 text-sm text-white outline-none transition placeholder:text-neutral-700 focus:border-white/25"
                        />
                      </label>
                      <input
                        value={issueLabels}
                        maxLength={250}
                        onChange={(event) => setIssueLabels(event.target.value)}
                        placeholder={t("githubWorkspace.issues.labelsPlaceholder")}
                        className="min-h-11 rounded-xl border border-neutral-800 bg-neutral-950 px-3 py-2.5 text-sm text-white outline-none transition placeholder:text-neutral-700 focus:border-white/25"
                      />
                      <Button
                        type="button"
                        variant="primary"
                        onClick={loadGitHubIssues}
                        disabled={Boolean(issues.action)}
                      >
                        <Search size={15} />
                        {t("githubWorkspace.issues.apply")}
                      </Button>
                    </div>
                  </article>

                  {issues.error && (
                    <Notice tone="warning" icon={<AlertTriangle size={15} />}>
                      {t(`githubWorkspace.issues.error.${issues.error}`)}
                    </Notice>
                  )}

                  {issuesResult?.issues.length ? (
                    <div className="grid gap-4 xl:grid-cols-[minmax(0,0.95fr)_minmax(380px,0.72fr)]">
                      <article className="cf-card overflow-hidden p-0">
                        <div className="flex items-center justify-between gap-3 border-b border-neutral-900 px-5 py-4">
                          <div>
                            <p className="text-sm font-semibold text-white">
                              {t("githubWorkspace.issues.listTitle")}
                            </p>
                            <p className="mt-1 text-xs text-neutral-600">
                              {t("githubWorkspace.issues.listCount", {
                                count: issuesResult?.issues.length ?? 0,
                              })}
                            </p>
                          </div>
                          <StatusPill tone="neutral">
                            {linkedRepository.fullName}
                          </StatusPill>
                        </div>

                        <div className="max-h-[620px] overflow-y-auto">
                          {issuesResult.issues.map((issue) => {
                            const isSelected = selectedIssue?.source.number === issue.source.number;
                            const isOpen = issue.state === "open";

                            return (
                              <button
                                key={issue.source.number}
                                type="button"
                                onClick={() => issues.select(issue.source.number)}
                                disabled={issues.action === "import"}
                                className={[
                                  "group flex w-full items-start gap-3 border-b border-neutral-900 px-5 py-4 text-left transition last:border-b-0",
                                  isSelected
                                    ? "bg-white/[0.055]"
                                    : "bg-black/10 hover:bg-white/[0.03]",
                                ].join(" ")}
                              >
                                <span
                                  className={[
                                    "mt-0.5 shrink-0",
                                    isOpen ? "text-emerald-300" : "text-violet-300",
                                  ].join(" ")}
                                >
                                  {isOpen ? <CircleDot size={18} /> : <CheckCircle2 size={18} />}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <p className="text-sm font-semibold leading-6 text-white">
                                    {issue.title}
                                  </p>
                                  <p className="mt-1 text-xs leading-5 text-neutral-600">
                                    #{issue.source.number} · {t("githubWorkspace.issues.updated", {
                                      date: formatDateTime(issue.updatedAt, notChecked, dateLocale),
                                    })} · {issue.author ?? t("githubWorkspace.common.unknown")}
                                  </p>
                                  {issue.labels.length > 0 ? (
                                    <div className="mt-2 flex flex-wrap gap-1.5">
                                      {issue.labels.slice(0, 5).map((label) => (
                                        <span
                                          key={label}
                                          className="rounded-full border border-neutral-800 bg-neutral-950 px-2 py-0.5 text-[10px] text-neutral-500"
                                        >
                                          {label}
                                        </span>
                                      ))}
                                    </div>
                                  ) : null}
                                </div>
                                <span className="mt-0.5 shrink-0 text-[11px] text-neutral-700">
                                  {issue.commentsCount}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </article>

                      <aside className="cf-card p-5">
                        <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                          {t("githubWorkspace.issues.previewEyebrow")}
                        </p>

                        {selectedIssue ? (
                          <>
                            <div className="mt-4 flex items-start gap-3">
                              <span
                                className={[
                                  "mt-0.5 shrink-0",
                                  selectedIssue.state === "open"
                                    ? "text-emerald-300"
                                    : "text-violet-300",
                                ].join(" ")}
                              >
                                {selectedIssue.state === "open" ? (
                                  <CircleDot size={20} />
                                ) : (
                                  <CheckCircle2 size={20} />
                                )}
                              </span>
                              <div className="min-w-0">
                                <h3 className="text-xl font-semibold leading-7 text-white">
                                  {selectedIssue.title}
                                </h3>
                                <p className="mt-1 text-sm leading-6 text-neutral-500">
                                  #{selectedIssue.source.number} · {selectedIssue.author ?? t("githubWorkspace.common.unknown")}
                                </p>
                              </div>
                            </div>

                            <div className="mt-4 flex flex-wrap gap-2">
                              <Button
                                type="button"
                                variant="primary"
                                onClick={issues.importIssue}
                                disabled={Boolean(issues.action)}
                              >
                                {issues.action === "import" ? (
                                  <Loader2 size={15} className="animate-spin" />
                                ) : (
                                  <ListChecks size={15} />
                                )}
                                {t("githubWorkspace.issues.createPackage")}
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                onClick={() => void issues.open(selectedIssue.source.number)}
                                disabled={Boolean(issues.action)}
                              >
                                <ExternalLink size={15} />
                                {t("githubWorkspace.issues.openIssue")}
                              </Button>
                            </div>

                            <div className="mt-5 grid gap-3 sm:grid-cols-2">
                              <SmallMeta
                                label={t("githubWorkspace.issues.labels")}
                                value={selectedIssue.labels.join(", ") || t("githubWorkspace.issues.none")}
                              />
                              <SmallMeta
                                label={t("githubWorkspace.issues.suggestedType")}
                                value={inferTaskTypeFromIssue(selectedIssue)}
                              />
                              <SmallMeta
                                label={t("githubWorkspace.issues.comments")}
                                value={String(selectedIssue.commentsCount)}
                              />
                              <SmallMeta
                                label={t("githubWorkspace.issues.created")}
                                value={formatDateTime(selectedIssue.createdAt, notChecked, dateLocale)}
                              />
                            </div>

                            <div className="mt-5 max-h-[320px] overflow-y-auto whitespace-pre-wrap break-words rounded-2xl border border-neutral-900 bg-black/45 p-4 text-sm leading-6 text-neutral-400">
                              {selectedIssue.body || t(selectedIssue.bodyStatus === "unavailable"
                                ? "githubWorkspace.issues.bodyUnavailable" : "githubWorkspace.issues.noBody")}
                            </div>
                            {selectedIssue.bodyStatus === "limited" && <p className="mt-2 text-xs text-neutral-500">{t("githubWorkspace.issues.bodyLimited")}</p>}
                          </>
                        ) : (
                          <div className="mt-4 rounded-2xl border border-dashed border-neutral-800 bg-black/25 p-8 text-center text-sm leading-6 text-neutral-500">
                            {t("githubWorkspace.issues.previewEmpty")}
                          </div>
                        )}
                      </aside>
                    </div>
                  ) : !issues.error ? (
                    <article className="cf-card p-10 text-center">
                      <span className="mx-auto grid size-12 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-500">
                        {issues.action === "list" && !issuesResult ? (
                          <Loader2 size={19} className="animate-spin" />
                        ) : (
                          <MessageSquareText size={19} />
                        )}
                      </span>
                      <h2 className="mt-5 text-lg font-semibold text-white">
                        {issues.action === "list" && !issuesResult
                          ? t("githubWorkspace.common.loading")
                          : t(issuesResult ? "githubWorkspace.issues.emptyTitle" : "githubWorkspace.issues.idleTitle")}
                      </h2>
                      <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-neutral-500">
                        {issues.action !== "list" && t(issuesResult ? "githubWorkspace.issues.emptyDescription" : "githubWorkspace.issues.idleDescription")}
                      </p>
                      <div className="mt-5 flex flex-wrap justify-center gap-2">
                        <Button
                          type="button"
                          variant="primary"
                          onClick={loadGitHubIssues}
                          disabled={Boolean(issues.action)}
                        >
                          {issues.action === "list" ? (
                            <Loader2 size={15} className="animate-spin" />
                          ) : (
                            <RefreshCw size={15} />
                          )}
                          {t("githubWorkspace.issues.refresh")}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => void issues.open()}
                          disabled={Boolean(issues.action)}
                        >
                          <ExternalLink size={15} />
                          {t("githubWorkspace.common.openGitHub")}
                        </Button>
                      </div>
                    </article>
                  ) : null}
                  {issuesResult && (issuesResult.number > 1 || issuesResult.hasNext) && (
                    <div className="flex items-center justify-end gap-3">
                      <Button type="button" variant="secondary" disabled={Boolean(issues.action) || issuesResult.number === 1}
                        onClick={() => issues.load(issueState, issuesResult.number - 1, issueSearch, issueLabels)}>{t("githubWorkspace.issues.previousPage")}</Button>
                      <span className="text-xs text-neutral-400">{t("githubWorkspace.issues.page", { count: issuesResult.number })}</span>
                      <Button type="button" variant="secondary" disabled={Boolean(issues.action) || !issuesResult.hasNext}
                        onClick={() => issues.load(issueState, issuesResult.number + 1, issueSearch, issueLabels)}>{t("githubWorkspace.issues.nextPage")}</Button>
                    </div>
                  )}
                </>
              )}
            </>
          ) : null}

          {activeTab === "security" ? (
            <>
              <article className="cf-card p-5">
                <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                      <ShieldCheck size={18} />
                    </span>
                    <div>
                      <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                        {t("githubWorkspace.security.eyebrow")}
                      </p>
                      <h2 className="mt-1 text-xl font-semibold tracking-[-0.035em] text-white">
                        {t("githubWorkspace.security.title")}
                      </h2>
                      <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-500">
                        {t("githubWorkspace.security.description")}
                      </p>
                    </div>
                  </div>
                  <StatusPill tone={connected ? "success" : "neutral"} icon={<LockKeyhole size={13} />}>
                    {connected
                      ? t("githubWorkspace.security.protected")
                      : t("githubWorkspace.status.disconnected")}
                  </StatusPill>
                </div>

                <div className="mt-5 grid gap-4 lg:grid-cols-2">
                  <div className="rounded-[1.35rem] border border-neutral-900 bg-black/35 p-5">
                    <div className="flex items-center gap-3">
                      <span className="grid size-9 place-items-center rounded-xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                        <LockKeyhole size={16} />
                      </span>
                      <h3 className="text-base font-semibold text-white">
                        {t("githubWorkspace.security.staysLocal")}
                      </h3>
                    </div>
                    <div className="mt-4 space-y-2">
                      {[
                        t("githubWorkspace.security.local1"),
                        t("githubWorkspace.security.local2"),
                        t("githubWorkspace.security.local3"),
                        t("githubWorkspace.security.local4"),
                      ].map((item) => (
                        <div
                          key={item}
                          className="flex items-start gap-3 rounded-xl border border-neutral-900 bg-black/35 px-3 py-2.5 text-xs leading-5 text-neutral-500"
                        >
                          <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-neutral-400" />
                          {item}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-[1.35rem] border border-neutral-900 bg-black/35 p-5">
                    <div className="flex items-center gap-3">
                      <span className="grid size-9 place-items-center rounded-xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                        <ExternalLink size={16} />
                      </span>
                      <h3 className="text-base font-semibold text-white">
                        {t("githubWorkspace.security.explicitOnly")}
                      </h3>
                    </div>
                    <div className="mt-4 space-y-2">
                      {[
                        t("githubWorkspace.security.external1"),
                        t("githubWorkspace.security.external2"),
                        t("githubWorkspace.security.external3"),
                        t("githubWorkspace.security.external4"),
                      ].map((item) => (
                        <div
                          key={item}
                          className="flex items-start gap-3 rounded-xl border border-neutral-900 bg-black/35 px-3 py-2.5 text-xs leading-5 text-neutral-500"
                        >
                          <ExternalLink size={14} className="mt-0.5 shrink-0 text-neutral-500" />
                          {item}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </article>

              <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
                <article className="cf-card p-5">
                  <div className="flex items-start gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                      <KeyRound size={18} />
                    </span>
                    <div>
                      <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                        {t("githubWorkspace.security.credentialsEyebrow")}
                      </p>
                      <h2 className="mt-1 text-lg font-semibold text-white">
                        {t("githubWorkspace.security.credentialsTitle")}
                      </h2>
                      <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-500">
                        {t("githubWorkspace.security.credentialsDescription")}
                      </p>
                    </div>
                  </div>
                  <div className="mt-5 grid gap-3 md:grid-cols-3">
                    <SmallMeta
                      label={t("githubWorkspace.security.account")}
                      value={status?.login ?? t("githubWorkspace.status.disconnected")}
                    />
                    <SmallMeta
                      label={t("githubWorkspace.security.scopes")}
                      value={scopesLabel}
                    />
                    <SmallMeta
                      label={t("githubWorkspace.security.lastChecked")}
                      value={formatDateTime(status?.lastCheckedAt ?? null, notChecked, dateLocale)}
                    />
                  </div>
                </article>

                <aside className="rounded-[1.5rem] border border-red-400/15 bg-red-400/[0.035] p-5">
                  <span className="grid size-10 place-items-center rounded-2xl border border-red-400/20 bg-red-400/[0.055] text-red-200">
                    <Unlink2 size={18} />
                  </span>
                  <h2 className="mt-5 text-lg font-semibold text-white">
                    {t("githubWorkspace.security.disconnectTitle")}
                  </h2>
                  <p className="mt-2 text-sm leading-6 text-neutral-500">
                    {t("githubWorkspace.security.disconnectDescription")}
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    className="mt-5 w-full border-red-400/20 text-red-200 hover:bg-red-400/[0.06]"
                    onClick={() => void auth.disconnect()}
                    disabled={!auth.state?.hasCredential || authBusy}
                  >
                    {auth.action === "sign-out" ? (
                      <Loader2 size={15} className="animate-spin" />
                    ) : (
                      <Unlink2 size={15} />
                    )}
                    {t("githubWorkspace.common.signOut")}
                  </Button>
                </aside>
              </div>

              <article className="cf-card p-5">
                <div className="flex items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
                    <FileCode2 size={18} />
                  </span>
                  <div>
                    <p className="cf-tech-label text-[10px] uppercase text-neutral-600">
                      {t("githubWorkspace.security.outputEyebrow")}
                    </p>
                    <h2 className="mt-1 text-lg font-semibold text-white">
                      {t("githubWorkspace.security.outputTitle")}
                    </h2>
                    <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-500">
                      {t("githubWorkspace.security.outputDescription")}
                    </p>
                  </div>
                </div>
              </article>
            </>
          ) : null}
        </motion.div>
      </AnimatePresence>

    </section>
  );
}
