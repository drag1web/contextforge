import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { animate, motion, useIsPresent, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform } from "framer-motion";
import { useTranslation } from "react-i18next";

import contextforgeLogoWhite from "../../assets/brand/contextforge-logo-white.png";
import { Button } from "../ui/Button";

export const STARTUP_STAGE_COUNT = 4;
const SPLASH_EASE = [0.16, 1, 0.3, 1] as const;

interface StartupSplashProps {
  attempt: number;
  completed: number;
  stage: string;
  failed: boolean;
  presented: boolean;
  showProgress: boolean;
  onPresented: () => void;
  onReadyToExit: () => void;
  onRetry?: () => void;
  onClose?: () => void;
}

export function StartupSplash({
  attempt, completed, stage, failed, presented, showProgress, onPresented, onReadyToExit, onRetry, onClose,
}: StartupSplashProps) {
  const { t } = useTranslation();
  const gradient = useId();
  const isPresent = useIsPresent();
  const reducedMotion = useReducedMotion();
  const [highWater, setHighWater] = useState({ attempt, completed });
  const steps = highWater.attempt === attempt ? Math.max(highWater.completed, completed) : completed;
  if (highWater.attempt !== attempt || highWater.completed !== steps) setHighWater({ attempt, completed: steps });

  useLayoutEffect(() => {
    let disposed = false;
    const frame = requestAnimationFrame(async () => {
      const confirm = window.contextforge?.windowControls?.startupLayoutReady;
      const visible = confirm ? await confirm().catch(() => false) : true;
      if (!disposed && visible === true) onPresented();
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
    };
  }, [onPresented]);

  const fullyReady = !failed && completed === STARTUP_STAGE_COUNT;
  const progressVisible = presented && (showProgress || failed);
  const progress = useMotionValue(0);
  const progressWidth = useTransform(progress, value => value + "%");
  const [visualPercent, setVisualPercent] = useState(0);
  const progressStartedAt = useRef<number | null>(null);
  const targetPercent = fullyReady ? 100 : Math.min(99, (100 * steps) / STARTUP_STAGE_COUNT);
  const readyToExit = fullyReady && visualPercent === 100;
  const displayedPercent = readyToExit ? 100 : Math.min(99, visualPercent);

  useMotionValueEvent(progress, "change", value => setVisualPercent(Math.floor(value)));

  useEffect(() => {
    if (!showProgress || failed) return;

    const now = performance.now();
    progressStartedAt.current ??= now;
    // Retarget during the reveal without restarting its two-second window.
    const remaining = Math.max(0, 2 - (now - progressStartedAt.current) / 1000);
    const animation = animate(progress, targetPercent, {
      ease: "linear",
      duration: reducedMotion ? 0 : Math.max(0.3, remaining),
      delay: reducedMotion ? remaining : 0,
    });
    return () => animation.stop();
  }, [showProgress, failed, progress, reducedMotion, targetPercent]);

  useEffect(() => {
    if (!readyToExit || !isPresent) return;

    // Paint the completed state before starting the exit transition.
    let exitFrame = 0;
    const readyFrame = requestAnimationFrame(() => {
      exitFrame = requestAnimationFrame(onReadyToExit);
    });
    return () => {
      cancelAnimationFrame(readyFrame);
      cancelAnimationFrame(exitFrame);
    };
  }, [readyToExit, isPresent, onReadyToExit]);

  const status = readyToExit ? t("splash.workspaceReady") : fullyReady ? t("splash.startupProgress") : stage;
  const intro = (duration: number, delay: number) => ({
    initial: { opacity: reducedMotion ? 1 : 0 },
    animate: { opacity: presented || reducedMotion ? 1 : 0 },
    transition: {
      duration: reducedMotion ? 0 : duration,
      delay: reducedMotion ? 0 : delay,
      ease: SPLASH_EASE,
    },
  });

  return (
    <motion.div
      data-startup-splash={failed ? "error" : readyToExit ? "ready" : "loading"}
      style={{ pointerEvents: isPresent ? "auto" : "none" }}
      initial={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reducedMotion ? 0 : 0.25, ease: [0.4, 0, 0.2, 1] }}
      className="fixed inset-0 z-[200] grid place-items-center overflow-hidden bg-black"
    >
      <div aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,rgba(255,255,255,0.012),transparent_24%,transparent_76%,rgba(255,255,255,0.008))]" />
      <div aria-hidden="true"
        className="pointer-events-none absolute -left-[20vw] top-[9vh] h-[30vh] w-[106vw] -rotate-[14deg] rounded-[50%] bg-[linear-gradient(104deg,transparent_12%,rgba(255,255,255,0.02)_30%,rgba(255,255,255,0.11)_45%,rgba(255,255,255,0.025)_66%,transparent_88%)] opacity-[0.44] blur-[64px]" />
      <div aria-hidden="true"
        className="pointer-events-none absolute -left-[18vw] top-[59vh] h-[24vh] w-[102vw] -rotate-[12deg] rounded-[50%] bg-[linear-gradient(103deg,transparent_10%,rgba(255,255,255,0.018)_35%,rgba(255,255,255,0.085)_58%,transparent_88%)] opacity-35 blur-[64px]" />

      <div
        className="relative z-10 flex w-[min(720px,calc(100vw-40px))] flex-col items-center text-center"
      >
        <div className="relative flex h-[clamp(108px,17vh,150px)] w-full max-w-[520px] items-center justify-center overflow-hidden">
          <div aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-1/2 h-16 w-[72%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/10 opacity-20 blur-[48px]" />
          <motion.img src={contextforgeLogoWhite} alt="ContextForge" draggable={false}
            width={1080} height={720} {...intro(0.5, 0)}
            initial={{ opacity: reducedMotion ? 1 : 0, scale: reducedMotion ? 1 : 0.96 }}
            animate={{ opacity: presented || reducedMotion ? 1 : 0, scale: presented || reducedMotion ? 1 : 0.96 }}
            className="relative z-10 h-auto w-full max-w-[500px] select-none object-contain" />
        </div>

        <motion.svg {...intro(0.35, 0.09)} data-startup-divider aria-hidden="true" width="84" height="12" viewBox="0 0 84 12">
          <defs>
            <linearGradient id={gradient} x1="0" y1="6" x2="84" y2="6" gradientUnits="userSpaceOnUse">
              <stop stopColor="white" stopOpacity="0" />
              <stop offset=".5" stopColor="white" stopOpacity=".45" />
              <stop offset="1" stopColor="white" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d="M0 6H84" stroke={"url(#" + gradient + ")"} />
          <path d="M42 2.5 45.5 6 42 9.5 38.5 6Z" fill="black" stroke="white" strokeOpacity=".45" />
        </motion.svg>

        <motion.p {...intro(0.4, 0.14)} className="mt-[14px] text-[clamp(13px,1.2vw,15px)] font-medium uppercase tracking-[0.18em] text-neutral-300">
          {t("splash.welcomeWord")}
        </motion.p>

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: progressVisible ? 1 : 0 }}
          transition={{ duration: reducedMotion ? 0 : 0.35, ease: SPLASH_EASE }}
          aria-hidden={!progressVisible}
          className="mt-[clamp(28px,5.5vh,44px)] w-full max-w-[430px]"
        >
          <div className="mb-3 flex items-center justify-between gap-4 px-0.5 text-[11px] font-medium text-neutral-400">
            <p role={failed ? "alert" : "status"} className="min-w-0 text-left leading-relaxed">{status}</p>
            <span className="shrink-0 font-mono">{displayedPercent}%</span>
          </div>
          <div role="progressbar" aria-label={t("splash.startupProgress")}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={displayedPercent}
            className="relative h-[2px] bg-gradient-to-r from-transparent via-white/[0.12] to-transparent">
            <motion.div
              style={{ width: progressWidth }}
              className="relative h-full bg-gradient-to-r from-white/55 via-white/90 to-white"
            >
              <span aria-hidden="true" className={
                "absolute right-0 top-1/2 size-1.5 translate-x-1/2 -translate-y-1/2 rounded-full bg-white " +
                (!failed && !fullyReady ? "motion-safe:animate-pulse" : "")
              } />
            </motion.div>
          </div>

          {failed && (
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {onRetry && <Button type="button" variant="secondary" onClick={onRetry}>{t("splash.retry")}</Button>}
              {onClose && <Button type="button" variant="ghost" onClick={onClose}>{t("splash.close")}</Button>}
            </div>
          )}
        </motion.div>
      </div>

      <motion.div {...intro(0.45, 0.2)} data-startup-brand className="pointer-events-none absolute inset-x-0 bottom-[clamp(32px,5vh,48px)] px-5 text-center">
        <p className="cf-tech-label text-[9px] font-medium tracking-[0.28em] text-neutral-500">POWERED BY</p>
        <p className="cf-tech-label mt-1 text-xs font-semibold tracking-[0.3em] text-neutral-300">KERNWISE LABS</p>
      </motion.div>
    </motion.div>
  );
}
