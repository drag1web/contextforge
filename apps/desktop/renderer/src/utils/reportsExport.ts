import type { ValidationCaseStatus, ValidationRunResult } from "../validation/validationManifest";

export type WorkspaceReportExportFormat = "md" | "txt";
type ReportsLanguage = "en" | "ru";

interface ValidationArchiveInput extends Pick<ValidationRunResult, "runId" | "startedAt" | "finishedAt" | "durationMs" | "cancelled"> {
  results: Array<{
    id: string;
    status: ValidationCaseStatus;
    durationMs: number;
    checks: Array<{ key: string; passed: boolean }>;
    actual: {
      understandingReadiness: string;
      interactionAction: string;
      qualityStatus: string | null;
      qualityScore: number | null;
      executionMode: string | null;
      effectiveTaskArea: string | null;
      selectedFileCount: number;
      authorizedTargetCount: number;
      warningCount: number;
      blockingReasonCount: number;
    } | null;
  }>;
}

export type ReportsExportRequest =
  | { kind: "workspace"; format: WorkspaceReportExportFormat }
  | { kind: "manifest" }
  | { kind: "validation"; run: ValidationArchiveInput };

export type ReportsExportReply = false | { fileName: string };

export function saveReportsExport(request: ReportsExportRequest, language: string | undefined): Promise<ReportsExportReply> {
  const save = window.contextforge?.saveReportsExport;
  if (!save) return Promise.reject(new Error("reports_export_failed"));
  const locale: ReportsLanguage = language?.startsWith("ru") ? "ru" : "en";
  return save(request, locale);
}

export function reportsExportErrorKey(error: unknown) {
  if (error instanceof Error && error.message === "reports_export_destination") return "destination";
  if (error instanceof Error && error.message === "reports_export_busy") return "busy";
  if (error instanceof Error && error.message === "reports_export_incomplete") return "incomplete";
  if (error instanceof Error && error.message === "reports_export_stale") return "stale";
  return "failed";
}

export function buildValidationArchiveInput(run: ValidationRunResult): ValidationArchiveInput {
  return {
    runId: run.runId,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    cancelled: run.cancelled,
    results: run.results.map(({ id, status, durationMs, checks, actual }) => ({
      id,
      status,
      durationMs,
      checks: checks.map(({ key, passed }) => ({ key, passed })),
      actual: actual && {
        understandingReadiness: actual.understandingReadiness,
        interactionAction: actual.interactionAction,
        qualityStatus: actual.qualityStatus,
        qualityScore: actual.qualityScore,
        executionMode: actual.executionMode,
        effectiveTaskArea: actual.effectiveTaskArea,
        selectedFileCount: actual.selectedPaths.length,
        authorizedTargetCount: actual.authorizedTargets.length,
        warningCount: actual.warnings.length,
        blockingReasonCount: actual.blockingReasons.length,
      },
    })),
  };
}
