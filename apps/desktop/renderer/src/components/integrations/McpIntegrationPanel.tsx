import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  CheckCircle2,
  Clipboard,
  Database,
  FileKey2,
  Loader2,
  LockKeyhole,
  Puzzle,
  Server,
  ShieldCheck,
  TerminalSquare,
  XCircle,
} from "lucide-react";

import type { DesktopMcpContextReview, DesktopMcpStatus } from "../../types/desktopMcp";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";

function PanelCard({
  icon,
  eyebrow,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  eyebrow: string;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <section className="rounded-[1.6rem] border border-neutral-900 bg-[linear-gradient(180deg,rgba(255,255,255,0.025),rgba(0,0,0,0.15))] p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-300">
          {icon}
        </span>
        <div className="min-w-0">
          <p className="cf-tech-label text-[9px] uppercase text-neutral-600">
            {eyebrow}
          </p>
          <h3 className="mt-1 text-base font-semibold text-white">{title}</h3>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-neutral-500">
            {description}
          </p>
        </div>
      </div>
      {children ? <div className="mt-5">{children}</div> : null}
    </section>
  );
}

function PermissionRow({
  title,
  description,
  enabled,
  locked,
  onChange,
}: {
  title: string;
  description: string;
  enabled: boolean;
  locked?: boolean;
  onChange?: (enabled: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-neutral-900 bg-black/30 px-4 py-3 sm:flex-nowrap">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-neutral-200">{title}</p>
        <p className="mt-1 text-xs leading-5 text-neutral-600">{description}</p>
      </div>
      {locked ? (
        <span className="grid size-7 shrink-0 place-items-center rounded-full border border-neutral-800 text-neutral-400">
          <Check size={13} />
        </span>
      ) : (
        <Switch
          checked={enabled}
          disabled={!onChange}
          label={title}
          onCheckedChange={(next) => onChange?.(next)}
        />
      )}
    </div>
  );
}

export function McpIntegrationPanel({ onContextReview, onTaskPackSaved }: {
  onContextReview: (review: DesktopMcpContextReview) => void;
  onTaskPackSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const bridge = window.contextforge?.desktopMcp;
  const [status, setStatus] = useState<DesktopMcpStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"load" | "settings" | "copy" | null>(null);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState(false);
  const [copied, setCopied] = useState<"command" | "config" | null>(null);
  const version = useRef(0);
  const changing = useRef(false);
  const mounted = useRef(false);
  const [reviewingCreate, setReviewingCreate] = useState(false);
  const [createResult, setCreateResult] = useState<"saved" | "declined" | "unavailable" | null>(null);

  async function reviewCreate(language: "ru" | "en") {
    if (!bridge || reviewingCreate) return;
    setReviewingCreate(true);
    setCreateResult(null);
    try {
      const result = await bridge.reviewCreate(language);
      if (result.kind === "saved") onTaskPackSaved();
      if (!mounted.current) return;
      if (result.kind === "review") onContextReview(result);
      else setCreateResult(result.kind);
    } catch {
      if (mounted.current) setCreateResult("unavailable");
    } finally { if (mounted.current) setReviewingCreate(false); }
  }

  async function change(operation: () => Promise<DesktopMcpStatus>) {
    if (changing.current) return;
    changing.current = true;
    ++version.current;
    setBusy(true);
    setError(null);
    try {
      setStatus(await operation());
    } catch {
      setError("settings");
    } finally {
      changing.current = false;
      setBusy(false);
    }
  }

  async function copy(kind: "command" | "config") {
    try {
      if (!await bridge?.copyConfiguration(kind)) throw new Error();
      setCopied(kind);
      setError(previous => previous === "copy" ? null : previous);
    } catch {
      setError("copy");
    }
  }

  async function selfTest() {
    if (!bridge || testing) return;
    setTesting(true);
    setTestError(false);
    try { await bridge.selfTest(); }
    catch { setTestError(true); }
    finally { setTesting(false); }
  }

  useEffect(() => {
    if (!bridge) return;
    mounted.current = true;
    let active = true;
    let requesting = false;
    async function refresh() {
      if (!bridge || changing.current || requesting) return;
      const request = ++version.current;
      requesting = true;
      try {
        const next = await bridge.status();
        if (active && request === version.current) {
          setStatus(next);
          setError(previous => previous === "load" ? null : previous);
        }
      } catch {
        if (active && request === version.current) { setStatus(null); setError("load"); }
      } finally { requesting = false; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => { active = false; mounted.current = false; window.clearInterval(timer); };
  }, [bridge]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const createRequest = status?.createRequest;
  useEffect(() => {
    if (createRequest === "awaitingApproval") setCreateResult(null);
  }, [createRequest]);

  if (!status && bridge && !error) {
    return (
      <div className="rounded-2xl border border-neutral-900 bg-black/35 p-5 text-sm text-neutral-500">
        <Loader2 size={15} className="mr-2 inline animate-spin" />
        {t("integrationsHub.mcp.loading")}
      </div>
    );
  }

  if (!status || !bridge) {
    return (
      <div className="rounded-2xl border border-red-400/20 bg-red-950/15 p-5 text-sm text-red-200">
        {t("integrationsHub.mcp.errors.load")}
      </div>
    );
  }

  const readiness = !status.available ? "error" : !status.enabled ? "disabled" : !status.configuration.ready ? "needs_setup" : "ready";
  const readinessLabel = t(`integrationsHub.mcp.readiness.${readiness}`);
  const language = i18n.resolvedLanguage?.startsWith("ru") ? "ru" : "en";
  const connection = status.state;
  const clientTitle = t(`integrationsHub.mcp.desktop.connection.${connection}.title`);
  const clientDescription = t(`integrationsHub.mcp.desktop.connection.${connection}.description`);
  const testRunning = testing || status.testing;

  return (
    <div className="space-y-5">
      {error ? (
        <div className="rounded-2xl border border-red-400/20 bg-red-950/15 px-4 py-3 text-sm text-red-200">
          {t(`integrationsHub.mcp.errors.${error}`)}
        </div>
      ) : null}

      <PanelCard
        icon={<Puzzle size={17} />}
        eyebrow={t("integrationsHub.mcp.statusEyebrow")}
        title={t("integrationsHub.mcp.title")}
        description={t("integrationsHub.mcp.description")}
      >
        <div className="grid gap-3 md:grid-cols-3">
          {[
            {
              label: t("integrationsHub.mcp.metrics.state"),
              value: readinessLabel,
              icon: readiness === "ready" ? <CheckCircle2 size={14} /> : <XCircle size={14} />,
            },
            {
              label: t("integrationsHub.mcp.metrics.transport"),
              value: "STDIO",
              icon: <TerminalSquare size={14} />,
            },
            {
              label: t("integrationsHub.mcp.desktop.client"),
                value: clientTitle,
              icon: <Server size={14} />,
            },
          ].map((metric) => (
            <div
              key={metric.label}
              className="rounded-2xl border border-neutral-900 bg-black/30 p-4"
            >
              <div className="flex items-center gap-2 text-neutral-600">
                {metric.icon}
                <span className="cf-tech-label text-[9px] uppercase">
                  {metric.label}
                </span>
              </div>
              <p className="mt-2 truncate text-sm font-semibold text-white">
                {metric.value}
              </p>
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-neutral-900 bg-black/30 px-4 py-3 sm:flex-nowrap">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-neutral-200">
              {t("integrationsHub.mcp.enableTitle")}
            </p>
            <p className="mt-1 text-xs text-neutral-600">
              {t("integrationsHub.mcp.desktop.enableDescription")}
            </p>
          </div>
          <Switch
            checked={status.enabled}
            disabled={busy || !status.available}
            label={t("integrationsHub.mcp.enableTitle")}
            onCheckedChange={(enabled) => void change(() => bridge.setEnabled(enabled))}
          />
        </div>
      </PanelCard>

      <div className="grid gap-5 xl:grid-cols-2">
        <PanelCard
          icon={<ShieldCheck size={17} />}
          eyebrow={t("integrationsHub.mcp.permissionsEyebrow")}
          title={t("integrationsHub.mcp.desktop.permissionsTitle")}
          description={t("integrationsHub.mcp.desktop.permissionsDescription")}
        >
          <div className="space-y-2">
            <PermissionRow
              title={t("integrationsHub.mcp.permissions.projects")}
              description={t("integrationsHub.mcp.desktop.projectsDescription")}
              enabled
              locked
            />
            <PermissionRow
              title={t("integrationsHub.mcp.permissions.memory")}
              description={t("integrationsHub.mcp.desktop.memoryDescription")}
              enabled
              locked
            />
            <PermissionRow
              title={t("integrationsHub.mcp.permissions.taskPacks")}
              description={t("integrationsHub.mcp.permissions.taskPacksDescription")}
              enabled
              locked
            />
            <PermissionRow
              title={t("integrationsHub.mcp.permissions.create")}
              description={t("integrationsHub.mcp.desktop.createDescription")}
              enabled={status.allowCreate}
              onChange={status.enabled && !busy ? enabled => void change(() => bridge.setCreateAllowed(enabled)) : undefined}
            />
          </div>
          {status.createRequest === "awaitingApproval" && !reviewingCreate && (
            <Button className="mt-3" type="button" onClick={() => void reviewCreate(language)}>
              {t("integrationsHub.mcp.desktop.reviewCreate")}
            </Button>
          )}
          {(status.createRequest === "running" || reviewingCreate) && (
            <p role="status" className="mt-3 text-xs text-neutral-300">{t("integrationsHub.mcp.desktop.createRunning")}</p>
          )}
          {!reviewingCreate && !status.createRequest && createResult && (
            <p role="status" className="mt-3 text-xs text-neutral-300">{t(`integrationsHub.mcp.desktop.createResult.${createResult}`)}</p>
          )}
          <div className="mt-3 flex items-start gap-3 rounded-2xl border border-amber-300/15 bg-amber-300/[0.045] p-4 text-xs leading-5 text-amber-100/70">
            <LockKeyhole size={15} className="mt-0.5 shrink-0" />
            {t("integrationsHub.mcp.desktop.writeBoundary")}
          </div>
        </PanelCard>

        <PanelCard
          icon={<Database size={17} />}
          eyebrow={t("integrationsHub.mcp.desktop.client")}
          title={clientTitle}
          description={clientDescription}
        >
          {status.issue && (
            <p role="status" className="mb-3 text-xs leading-5 text-neutral-300">
              {t(`integrationsHub.mcp.desktop.issue.${status.issue}`)}
            </p>
          )}
          {connection === "awaitingApproval" && (
            <Button type="button" disabled={busy} onClick={() => void change(() => bridge.reviewClient(language))}>
              {t("integrationsHub.mcp.desktop.review")}
            </Button>
          )}
          {(connection === "connected" || connection === "connecting") && (
            <Button type="button" disabled={busy} onClick={() => void change(() => bridge.disconnect())}>
              {t("integrationsHub.mcp.desktop.disconnect")}
            </Button>
          )}
          <div className="mt-4 border-t border-neutral-800 pt-4">
            <p className="mb-3 text-xs leading-5 text-neutral-500">
              {t("integrationsHub.mcp.desktop.selfTestDescription")}
            </p>
            <Button type="button" variant="secondary" onClick={() => void selfTest()}
              disabled={!status.enabled || !status.available || !status.configuration.ready || testRunning}>
              {testRunning && <Loader2 size={14} className="animate-spin" />}
              {t(`integrationsHub.mcp.desktop.${testRunning ? "selfTestRunning" : "selfTestAction"}`)}
            </Button>
            {!testRunning && (testError || status.lastTest?.ok === false) && (
              <p role="alert" className="mt-3 text-xs leading-5 text-red-200">
                {t("integrationsHub.mcp.desktop.selfTestError")}
              </p>
            )}
            {!testRunning && !testError && status.lastTest?.ok && (
              <p role="status" className="mt-3 text-xs leading-5 text-neutral-300">
                {t("integrationsHub.mcp.desktop.selfTestPassed", status.lastTest)}
              </p>
            )}
          </div>
        </PanelCard>
      </div>

      <PanelCard
        icon={<TerminalSquare size={17} />}
        eyebrow={t("integrationsHub.mcp.codexEyebrow")}
        title={t("integrationsHub.mcp.codexTitle")}
        description={t("integrationsHub.mcp.codexDescription")}
      >
        {!status.configuration.ready ? (
          <div className="mb-4 rounded-2xl border border-amber-300/15 bg-amber-300/[0.045] px-4 py-3 text-xs leading-5 text-amber-100/70">
            {t("integrationsHub.mcp.desktop.buildWarning")}
          </div>
        ) : null}
        <div className="grid gap-4 xl:grid-cols-2">
          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-xs font-medium text-neutral-400">
                {t("integrationsHub.mcp.commandLabel")}
              </p>
              <Button
                type="button"
                variant="ghost"
                disabled={!status.configuration.ready}
                onClick={() => void copy("command")}
              >
                {copied === "command" ? <Check size={13} /> : <Clipboard size={13} />}
                {copied === "command"
                  ? t("integrationsHub.mcp.copied")
                  : t("integrationsHub.mcp.copyCommand")}
              </Button>
            </div>
            <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-all rounded-2xl border border-neutral-900 bg-black/50 p-4 text-xs leading-5 text-neutral-400">
              {status.configuration.command}
            </pre>
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-xs font-medium text-neutral-400">
                {t("integrationsHub.mcp.configLabel")}
              </p>
              <Button
                type="button"
                variant="ghost"
                disabled={!status.configuration.ready}
                onClick={() => void copy("config")}
              >
                {copied === "config" ? <Check size={13} /> : <Clipboard size={13} />}
                {copied === "config"
                  ? t("integrationsHub.mcp.copied")
                  : t("integrationsHub.mcp.copyConfig")}
              </Button>
            </div>
            <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-all rounded-2xl border border-neutral-900 bg-black/50 p-4 text-xs leading-5 text-neutral-400">
              {status.configuration.config}
            </pre>
          </div>
        </div>
        <ol className="mt-4 grid gap-2 text-xs leading-5 text-neutral-500 md:grid-cols-4">
          {[1, 2, 3, 4].map((step) => (
            <li key={step} className="rounded-xl border border-neutral-900 bg-black/25 p-3">
              <span className="mr-2 text-neutral-300">{step}.</span>
              {t(`integrationsHub.mcp.desktop.steps.${step}`)}
            </li>
          ))}
        </ol>
      </PanelCard>

      <PanelCard
        icon={<FileKey2 size={17} />}
        eyebrow={t("integrationsHub.mcp.securityEyebrow")}
        title={t("integrationsHub.mcp.securityTitle")}
        description={t("integrationsHub.mcp.securityDescription")}
      >
        <div className="grid gap-2 md:grid-cols-2">
          {[1, 2, 3, 4].map((item) => (
            <div
              key={item}
              className="flex items-start gap-3 rounded-2xl border border-neutral-900 bg-black/30 px-4 py-3 text-xs leading-5 text-neutral-500"
            >
              <ShieldCheck size={14} className="mt-0.5 shrink-0 text-neutral-300" />
              {t(`integrationsHub.mcp.desktop.securityItems.${item}`)}
            </div>
          ))}
        </div>
      </PanelCard>
    </div>
  );
}
