import { Brain } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { useProjectMemory } from "../../hooks/useProjectMemory";
import { Button } from "../ui/Button";

export function TaskPackProjectMemory({
  state, selectedIds, disabled, onToggle, onRetry,
}: {
  state: ReturnType<typeof useProjectMemory>["state"];
  selectedIds: number[];
  disabled: boolean;
  onToggle: (id: number) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const enabled = state.status === "ready" ? state.memories.filter(note => note.isEnabled) : [];

  return (
    <section className="space-y-2 rounded-xl border border-neutral-900 bg-black/35 p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
        <Brain aria-hidden="true" size={15} />
        {t("contextBuilder.memoryWorkspaceTitle")}
        {state.status === "ready" && (
          <span className="ml-auto text-xs font-normal text-neutral-400">
            {t("localTaskPack.memorySelected", { count: selectedIds.length, total: enabled.length })}
          </span>
        )}
      </h3>
      {state.status === "loading" && (
        <p role="status" className="text-sm text-neutral-400">{t("contextBuilder.memoryLoading")}</p>
      )}
      {state.status === "error" && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-neutral-300">{t("contextBuilder.memoryLoadFailed")}</p>
          <Button type="button" disabled={disabled} onClick={onRetry}>{t("projectRead.retry")}</Button>
        </div>
      )}
      {state.status === "accessUnavailable" && (
        <p role="alert" className="text-sm text-neutral-300">{t("localTaskPack.projectAccessRequired")}</p>
      )}
      {state.status === "ready" && (enabled.length === 0 ? (
        <p className="text-sm text-neutral-400">{t("localTaskPack.memoryEmpty")}</p>
      ) : (
        <>
          <p className="text-xs leading-relaxed text-neutral-400">{t("localTaskPack.memoryHelp")}</p>
          <fieldset disabled={disabled} className="max-h-52 space-y-1 overflow-y-auto rounded-xl border border-white/10 p-2">
            <legend className="sr-only">{t("localTaskPack.memorySelection")}</legend>
            {enabled.map(note => (
              <label key={note.id} className="flex items-start gap-3 rounded-lg px-2 py-2 text-sm hover:bg-white/5">
                <input type="checkbox" checked={selectedIds.includes(note.id)} onChange={() => onToggle(note.id)}
                  aria-label={note.title} className="mt-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2" />
                <span className="min-w-0 break-words">
                  <span className="block font-medium text-neutral-200">{note.title}</span>
                  <span className="block whitespace-pre-wrap text-xs leading-relaxed text-neutral-400">{note.content}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </>
      ))}
    </section>
  );
}
