import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Bot, CheckCircle2, FileSearch, Loader2, RefreshCw, ScanSearch, ShieldCheck, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

interface LoadingOverlayProps {
  isVisible: boolean;
  message: string;
  scanStage?: "scan" | "refresh" | null;
  scanCompleted?: boolean;
}

const SCAN_FILL_SECONDS = 0.12;

const GENERATION_STAGES = [
  {
    id: "analyze",
    icon: Sparkles
  },
  {
    id: "select",
    icon: FileSearch
  },
  {
    id: "validate",
    icon: ShieldCheck
  },
  {
    id: "compose",
    icon: Bot
  }
] as const;

function isGenerationMessage(message: string) {
  const normalized = message.toLowerCase();
  return normalized.includes("task pack")
    || normalized.includes("generat")
    || normalized.includes("ollama")
    || normalized.includes("selected file")
    || normalized.includes("context");
}

function getStageIndex(progress: number) {
  if (progress < 30) return 0;
  if (progress < 56) return 1;
  if (progress < 80) return 2;
  return 3;
}

export function LoadingOverlay({ isVisible, message, scanStage, scanCompleted = false }: LoadingOverlayProps) {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();
  const [progress, setProgress] = useState(10);
  const isOllamaGeneration = message.toLowerCase().includes("ollama");
  const isPromptGeneration = isGenerationMessage(message);
  const activeStageIndex = getStageIndex(progress);

  useEffect(() => {
    if (!isVisible || scanStage) {
      setProgress(10);
      return;
    }

    setProgress(12);
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const slowCap = isOllamaGeneration ? 92 : 88;
      const next = Math.min(slowCap, 12 + Math.log10(1 + elapsed / 180) * 34 + elapsed / 2400);
      setProgress(next);
    }, 420);

    return () => window.clearInterval(timer);
  }, [isOllamaGeneration, isVisible, scanStage]);

  const activeStage = useMemo(
    () => GENERATION_STAGES[activeStageIndex] ?? GENERATION_STAGES[0],
    [activeStageIndex]
  );

  const ActiveIcon = scanStage === "scan" ? ScanSearch : scanStage === "refresh" ? RefreshCw : activeStage.icon;
  const scanLabel = scanStage ? t(`loadingOverlay.scanning.${scanStage}.label`) : null;
  const safeProgress = Math.max(8, Math.min(96, progress));

  return (
    <AnimatePresence custom={scanCompleted}>
      {isVisible && (
        <motion.div
          className="fixed inset-0 z-[9997] flex items-center justify-center bg-black/78 px-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit="dismiss"
          variants={{
            dismiss: (completed: boolean) => ({
              opacity: 0,
              transition: { duration: 0.18, delay: scanStage && completed && !reduceMotion ? SCAN_FILL_SECONDS : 0 }
            })
          }}
          transition={{ duration: 0.18 }}
        >
          <motion.div
            className="cf-performance-stable relative w-full max-w-xl overflow-hidden rounded-[1.75rem] border border-white/10 bg-neutral-950/95 p-6 shadow-[0_24px_72px_rgba(0,0,0,0.68)]"
            initial={{ opacity: 0, y: scanStage ? 0 : 18, scale: scanStage ? 1 : 0.975 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={scanStage ? undefined : { opacity: 0, y: 12, scale: 0.98 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className="relative">
              <div className="flex items-start gap-4">
                <div className="relative grid size-14 shrink-0 place-items-center rounded-2xl border border-white/10 bg-black/55 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                  <ActiveIcon size={22} />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-semibold text-white">
                        {scanStage ? t("loadingOverlay.scanning.title") : isPromptGeneration
                          ? t("loadingOverlay.generatingTaskPack")
                          : isOllamaGeneration
                            ? t("loadingOverlay.ollamaGenerating")
                            : t("loadingOverlay.working")}
                      </p>
                      <p className={`mt-1 text-xs ${scanStage ? "text-neutral-400" : "text-neutral-500"}`} role={scanStage ? "status" : undefined}>
                        {scanLabel ?? <>{t(`loadingOverlay.stages.${activeStage.id}.label`)} · {Math.round(safeProgress)}%</>}
                      </p>
                    </div>

                    <Loader2 size={18} className={`shrink-0 text-neutral-500 ${scanStage && reduceMotion ? "" : "animate-spin"}`} />
                  </div>

                  <p className="mt-4 text-sm leading-6 text-neutral-300">
                    {scanStage ? t(`loadingOverlay.scanning.${scanStage}.detail`) : message}
                  </p>
                </div>
              </div>

              <div
                className="mt-6 overflow-hidden rounded-full border border-white/10 bg-black/70 p-1"
                role={scanStage ? "progressbar" : undefined}
                aria-label={scanLabel ?? undefined}
              >
                {scanStage ? (
                  <div className="relative overflow-hidden rounded-full">
                    <motion.div
                      className="cf-scan-progress-segment h-2 w-1/3 rounded-full bg-white"
                      exit="finish"
                      variants={{
                        finish: (completed: boolean) => completed
                          ? { opacity: 0, transition: { duration: reduceMotion ? 0 : SCAN_FILL_SECONDS } }
                          : {}
                      }}
                    />
                    <motion.div
                      className="absolute inset-0 origin-left rounded-full bg-white"
                      initial={{ scaleX: 0 }}
                      exit="finish"
                      variants={{
                        finish: (completed: boolean) => completed
                          ? { scaleX: 1, transition: { duration: reduceMotion ? 0 : SCAN_FILL_SECONDS, ease: "easeOut" } }
                          : {}
                      }}
                    />
                  </div>
                ) : <motion.div
                  key="generation"
                  className="h-2 rounded-full bg-white"
                  initial={{ width: "8%" }}
                  animate={{ width: `${safeProgress}%` }}
                  transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                />}
              </div>

              {!scanStage && <div className="mt-5 grid gap-2 sm:grid-cols-4">
                {GENERATION_STAGES.map((stage, index) => {
                  const StageIcon = stage.icon;
                  const isDone = index < activeStageIndex;
                  const isActive = index === activeStageIndex;

                  return (
                    <div
                      key={stage.id}
                      className={[
                        "rounded-2xl border p-3 transition",
                        isActive
                          ? "border-white/20 bg-white/[0.07] text-white"
                          : isDone
                            ? "border-white/10 bg-white/[0.035] text-neutral-300"
                            : "border-white/5 bg-black/35 text-neutral-600"
                      ].join(" ")}
                    >
                      <div className="mb-2 flex items-center gap-2">
                        {isDone ? <CheckCircle2 size={14} /> : <StageIcon size={14} />}
                        <span className="text-[11px] font-medium">
                          {t(`loadingOverlay.stages.${stage.id}.label`)}
                        </span>
                      </div>
                      <p className="text-[10px] leading-4 text-neutral-500">
                        {t(`loadingOverlay.stages.${stage.id}.detail`)}
                      </p>
                    </div>
                  );
                })}
              </div>}

              {!scanStage && isOllamaGeneration && (
                <div className="mt-5 rounded-2xl border border-white/10 bg-black/45 px-4 py-3 text-xs leading-5 text-neutral-500">
                  {t("loadingOverlay.localModelNote")}
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
