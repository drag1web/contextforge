import { useTranslation } from "react-i18next";
import type { Project } from "../../types";
import type { ProjectRegistration, ProjectRegistrationState } from "../../types/projectRegistrations";
import { Button } from "../ui/Button";

export function ProjectLoadNotice({ registrations, onRetry }: {
  registrations: ProjectRegistrationState;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  if (registrations.status === "loading") {
    return <p role="status" className="cf-card p-4 text-sm text-neutral-400">{t("projectRead.loading")}</p>;
  }
  if (registrations.status === "error") {
    return (
      <div className="cf-card flex flex-wrap items-center gap-3 p-4 text-sm">
        <p role="alert" className="text-neutral-300">{t("projectRead.loadFailed")}</p>
        <Button type="button" onClick={onRetry}>{t("projectRead.retry")}</Button>
      </div>
    );
  }
  return null;
}

export function ProjectAccessSettings({ registration, disabled, onReconnect, onRevoke }: {
  registration: ProjectRegistration;
  disabled: boolean;
  onReconnect: (reference: string) => void;
  onRevoke: (reference: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <details className="rounded-xl border border-neutral-900 bg-black/25 p-3 text-sm">
      <summary className="cursor-pointer text-neutral-300">{t("projectRead.settings")}</summary>
      <p className="my-2 text-xs text-neutral-400">
        {t(registration.trusted ? "projectRead.trusted" : "projectRead.session")}
      </p>
      <Button type="button" disabled={disabled} onClick={() => {
        if (registration.trusted) onRevoke(registration.reference);
        else onReconnect(registration.reference);
      }}>
        {t(registration.trusted ? "projectRead.removeTrust" : "projectRead.setTrust")}
      </Button>
    </details>
  );
}

export function getWorkspaceProjectEntries(projects: Project[], registrations: ProjectRegistrationState):
  ({ project: Project; registration?: ProjectRegistration } |
   { project?: undefined; registration: ProjectRegistration })[] {
  const active = new Map(projects.map(project => [project.id, project]));
  const listed = registrations.status === "ready" ? registrations.data.projects : [];
  const entries = listed.map(registration => {
    const project = registration.activeProjectId === null ? undefined : active.get(registration.activeProjectId);
    if (project) active.delete(project.id);
    return project ? { project, registration } : { registration };
  });
  return [...entries, ...[...active.values()].map(project => ({ project }))];
}
