import { useEffect, useRef, useState, type ComponentType } from "react";
import { AnimatePresence, MotionConfig, motion, useIsPresent, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ArrowRight,
  Bot,
  CheckCircle2,
  Database,
  Download,
  FileText,
  FolderOpen,
  FolderPlus,
  Gauge,
  GitBranch,
  GitCompareArrows,
  Languages,
  Lightbulb,
  ListChecks,
  LockKeyhole,
  ScanLine,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Zap,
  type LucideIcon
} from "lucide-react";

import contextforgeMarkWhite from "../../assets/brand/contextforge-mark-white.png";
import { appMeta } from "../../config/appMeta";
import { Button } from "../ui/Button";
import { OnboardingCinematic } from "./OnboardingCinematic";
import { OnboardingFinalExperience, OnboardingFinalScene } from "./OnboardingFinalExperience";
import { OnboardingPersonalization } from "./OnboardingPersonalization";
import { OnboardingLesson } from "./OnboardingLesson";
import { ProjectsOnboardingPreview, ReadinessOnboardingPreview } from "./ProjectOnboardingPreviews";
import { AgentsWorkflowPreview, ContextReviewWorkflowPreview, TaskBuilderWorkflowPreview, TaskPacksWorkflowPreview } from "./WorkflowOnboardingPreviews";
import { WorkspaceOverviewPreview } from "./WorkspaceOverviewPreview";
import { DiffReviewOnboardingPreview, LocalChangesOnboardingPreview, SettingsOnboardingPreview } from "./WorkspaceToolsOnboardingPreviews";

interface FirstRunOnboardingOverlayProps {
  onStartSetup: () => void;
  onCloseSession: () => void;
}

type OnboardingStepId = "intro" | "personalize" | "tour" | "final";
interface TourLesson {
  id: string;
  icons: readonly LucideIcon[];
  Preview: ComponentType<{ reducedMotion: boolean }>;
}

const INTRO_EASE = [0.22, 1, 0.36, 1] as const;

const PHASE_ORDER: OnboardingStepId[] = ["intro", "personalize", "tour", "final"];

const TOUR_STEP_DEFINITIONS: readonly TourLesson[] = [
  {
    id: "dashboard",
    icons: [FolderOpen, Gauge, FileText], Preview: WorkspaceOverviewPreview,
  },
  {
    id: "projects",
    icons: [FolderPlus, ScanLine, Search], Preview: ProjectsOnboardingPreview,
  },
  {
    id: "details",
    icons: [Gauge, ListChecks, Lightbulb], Preview: ReadinessOnboardingPreview,
  },
  {
    id: "agents",
    icons: [Bot, FileText, ShieldCheck], Preview: AgentsWorkflowPreview,
  },
  {
    id: "builder",
    icons: [Sparkles, Settings, ListChecks], Preview: TaskBuilderWorkflowPreview,
  },
  {
    id: "review",
    icons: [FileText, Search, CheckCircle2], Preview: ContextReviewWorkflowPreview,
  },
  {
    id: "archive",
    icons: [Archive, FileText, Download], Preview: TaskPacksWorkflowPreview,
  },
  { id: "localChanges", icons: [GitBranch, FileText, LockKeyhole], Preview: LocalChangesOnboardingPreview },
  { id: "diff", icons: [GitCompareArrows, ListChecks, Search], Preview: DiffReviewOnboardingPreview },
  { id: "settings", icons: [Languages, Settings, Database], Preview: SettingsOnboardingPreview },
];

function PhaseProgress({ stepId, tourStepIndex, lessonNumber }: { stepId: OnboardingStepId; tourStepIndex: number; lessonNumber?: number }) {
  const phaseIndex = PHASE_ORDER.indexOf(stepId);
  const overallProgress = lessonNumber ?? (
    stepId === "intro"
      ? 1
      : stepId === "personalize"
        ? 2
        : stepId === "tour"
          ? 2 + tourStepIndex + 1
          : 13
  );
  const progressPercent = Math.round((overallProgress / 13) * 100);

  return (
    <div className="flex items-center gap-4">
      <div className="hidden w-36 overflow-hidden rounded-full border border-white/10 bg-white/[0.04] p-0.5 sm:block">
        <motion.div
          className="h-1.5 rounded-full bg-white shadow-[0_0_22px_rgba(255,255,255,0.45)]"
          initial={false}
          animate={{ width: `${progressPercent}%` }}
          transition={{ type: "spring", stiffness: 190, damping: 24 }}
        />
      </div>
      <div className="hidden items-center gap-2 sm:flex">
        {PHASE_ORDER.map((phase, index) => (
          <motion.span
            key={phase}
            layout
            className={`h-1.5 rounded-full ${
              index === phaseIndex
                ? "w-8 bg-white"
                : stepId === "final"
                  ? "w-4 bg-white/70"
                  : index < phaseIndex && stepId !== "personalize" && lessonNumber === undefined
                    ? "w-4 bg-emerald-300/80"
                    : "w-4 bg-white/15"
            }`}
          />
        ))}
      </div>
      <span className="rounded-full border border-white/10 bg-white/[0.035] px-2.5 py-1 text-[11px] font-semibold text-neutral-400">
        {overallProgress}/13
      </span>
    </div>
  );
}

export function FirstRunOnboardingOverlay({
  onStartSetup,
  onCloseSession
}: FirstRunOnboardingOverlayProps) {
  const { t } = useTranslation();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const isPresent = useIsPresent();
  const [stepId, setStepId] = useState<OnboardingStepId>("intro");
  const reducedMotion = Boolean(useReducedMotion());
  const [isSavingPersonalization, setIsSavingPersonalization] = useState(false);
  const [introVisible, setIntroVisible] = useState(false);
  const [tourStepIndex, setTourStepIndex] = useState(0);
  const dashboardRequested = useRef(false);
  const activeLesson = stepId === "tour" ? TOUR_STEP_DEFINITIONS[tourStepIndex] : undefined;
  const lessonNumber = activeLesson ? tourStepIndex + 3 : undefined;
  const isFinal = stepId === "final";
  const isLeavingFinal = isFinal && !isPresent;

  useEffect(() => {
    // Onboarding is prepared beneath the startup cover. Reveal the intro and
    // let it request its media once the workspace becomes interactive.
    const coveredWorkspace = overlayRef.current?.closest("[inert]");
    if (!coveredWorkspace) {
      setIntroVisible(true);
      return;
    }
    const observer = new MutationObserver(() => {
      if (!coveredWorkspace.hasAttribute("inert")) {
        setIntroVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(coveredWorkspace, { attributeFilter: ["inert"] });
    return () => observer.disconnect();
  }, []);

  function introEntrance(delay: number, distance = 0) {
    return {
      initial: reducedMotion ? false as const : { opacity: 0, y: distance },
      animate: { opacity: Number(introVisible), y: introVisible ? 0 : distance },
      transition: { duration: reducedMotion ? 0 : 0.62, delay: reducedMotion ? 0 : delay, ease: INTRO_EASE },
    };
  }


  useEffect(() => {
    if (!isPresent) {
      overlayRef.current?.setAttribute("inert", "");
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      overlayRef.current
        ?.querySelector<HTMLElement>("button:not([disabled])")
        ?.focus();
    });

    function keepFocusInside(event: KeyboardEvent) {
      if (event.key !== "Tab" || !overlayRef.current) return;

      const focusable = Array.from(
        overlayRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) {
        event.preventDefault();
        overlayRef.current.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }

    window.addEventListener("keydown", keepFocusInside, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", keepFocusInside, true);
    };
  }, [isPresent]);

  const goNextPhase = () => {
    const phaseIndex = PHASE_ORDER.indexOf(stepId);
    const nextStep = PHASE_ORDER[Math.min(PHASE_ORDER.length - 1, phaseIndex + 1)];
    setStepId(nextStep);
  };

  const goBackPhase = () => {
    const phaseIndex = PHASE_ORDER.indexOf(stepId);
    const prevStep = PHASE_ORDER[Math.max(0, phaseIndex - 1)];
    setStepId(prevStep);
  };

  const goNextTourStep = () => {
    if (tourStepIndex >= TOUR_STEP_DEFINITIONS.length - 1) {
      setStepId("final");
      return;
    }

    setTourStepIndex((current) => current + 1);
  };

  const goBackFromTour = () => {
    if (tourStepIndex <= 0) {
      setStepId("personalize");
      return;
    }

    setTourStepIndex((current) => current - 1);
  };

  const skipToFinal = () => setStepId("final");

  const launchDashboard = () => {
    if (dashboardRequested.current) return;
    dashboardRequested.current = true;
    onStartSetup();
  };

  return (
    <MotionConfig reducedMotion="user">
    <motion.div
      ref={overlayRef}
      key="contextforge-first-run-onboarding"
      role="dialog"
      aria-modal={isPresent || undefined}
      aria-hidden={!isPresent || undefined}
      aria-label={t("onboarding.dialogLabel")}
      tabIndex={-1}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={isFinal
        ? reducedMotion
          ? { opacity: 0, transition: { duration: 0 } }
          : { opacity: [1, 1, 0], transition: { duration: 0.74, times: [0, 0.32, 1], ease: INTRO_EASE } }
        : { opacity: 0 }}
      transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
      className="fixed inset-0 z-[85] overflow-auto bg-black text-neutral-100"
    >
      <AnimatePresence>
      <motion.section
        key="onboarding-surface"
        initial={{ opacity: 0, y: 18, scale: 0.985 }}
        animate={{ opacity: isLeavingFinal ? 0 : 1, y: 0, scale: 1 }}
        transition={isLeavingFinal
          ? { duration: reducedMotion ? 0 : 0.24, ease: INTRO_EASE }
          : { duration: 0.34, ease: [0.16, 1, 0.3, 1] }}
        className="relative mx-auto flex min-h-full w-full flex-col overflow-hidden"
      >
        {!isFinal && (
          <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,rgba(255,255,255,0.035),rgba(255,255,255,0.006)_42%,rgba(255,255,255,0))]" />
        )}

        <AnimatePresence>
          {stepId === "intro" && (
            <OnboardingCinematic key="context-core" revealed={introVisible} reducedMotion={reducedMotion} />
          )}
          {isFinal && (
            <OnboardingFinalScene key="workspace-ready" reducedMotion={reducedMotion} leaving={isLeavingFinal} />
          )}
        </AnimatePresence>

        <div className="relative flex min-h-screen flex-1 flex-col">
          <motion.header
            key={lessonNumber ?? stepId}
            {...introEntrance(0)}
            className={"onboarding-cinematic-header mx-auto flex w-full items-center justify-between gap-4 py-5" +
              (stepId === "personalize" ? " onboarding-personalization-header" : activeLesson || isFinal ? " onboarding-lesson-header" : "")}
          >
            <div className="flex shrink-0 items-center gap-2.5">
              <span className="flex size-7 items-center justify-center">
                <img src={contextforgeMarkWhite} alt="" draggable={false} className="size-7 object-contain" />
              </span>
              <span className="cf-brand-font text-xl font-semibold text-white">{appMeta.name}</span>
            </div>

            <div className="flex items-center gap-4">
              <PhaseProgress stepId={stepId} tourStepIndex={tourStepIndex} lessonNumber={lessonNumber} />
              <button
                type="button"
                onClick={isFinal ? launchDashboard : skipToFinal}
                disabled={stepId === "personalize" && isSavingPersonalization}
                className="rounded-full border border-white/10 bg-white/[0.035] px-3 py-1.5 text-xs font-semibold text-neutral-400 transition hover:border-white/20 hover:bg-white/[0.06] hover:text-white disabled:cursor-wait disabled:opacity-70"
              >
                {isFinal ? t("onboarding.actions.enterDashboard") : t("onboarding.actions.skipToWelcome")}
              </button>
            </div>
          </motion.header>

          <div className="relative grid w-full flex-1">
            {isFinal ? (
              <OnboardingFinalExperience
                reducedMotion={reducedMotion}
                onOpenWorkspace={launchDashboard}
                onBack={() => setStepId("tour")}
                onCloseSession={onCloseSession}
              />
            ) : (
              <AnimatePresence mode="wait">
              {stepId === "intro" && (
                <motion.div
                  key="intro-step"
                  exit={{ opacity: 0 }}
                  transition={{ duration: reducedMotion ? 0 : 0.22, ease: INTRO_EASE }}
                  className="onboarding-cinematic-layout w-full"
                >
                  <div className="onboarding-cinematic-grid">
                    <div className="onboarding-cinematic-copy">
                      <motion.div {...introEntrance(0.06, 9)}>
                        <h1 className="cf-display-font onboarding-cinematic-heading text-white">
                          {t("onboarding.intro.title")}
                        </h1>
                        <p className="mt-6 max-w-[31rem] text-[clamp(.875rem,1.17vw,1.12rem)] leading-[1.7] text-neutral-300">
                          {t("onboarding.intro.description")}
                        </p>
                      </motion.div>

                      <motion.ul {...introEntrance(0.13, 7)} className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-3 text-[clamp(.875rem,1vw,1.15rem)] leading-snug text-neutral-300 xl:mt-9 xl:gap-x-7">
                        <li className="flex items-center gap-3">
                          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/[0.055] text-white">
                            <Zap size={21} strokeWidth={1.6} aria-hidden="true" />
                          </span>
                          <span className="max-w-[9rem]">{t("onboarding.intro.automatic")}</span>
                        </li>
                        <li className="onboarding-cinematic-local flex items-center gap-3 pl-4 xl:pl-6">
                          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/[0.055] text-white">
                            <LockKeyhole size={19} strokeWidth={1.6} aria-hidden="true" />
                          </span>
                          <span className="max-w-[8.2rem]">{t("onboarding.intro.local")}</span>
                        </li>
                      </motion.ul>

                      <motion.div {...introEntrance(0.2, 7)} className="onboarding-cinematic-actions mt-8 flex flex-wrap items-center gap-3 xl:mt-12">
                        <Button variant="primary" onClick={goNextPhase}>
                          {t("onboarding.intro.start")}
                          <ArrowRight size={17} aria-hidden="true" />
                        </Button>
                        <Button variant="secondary" onClick={skipToFinal}>
                          {t("onboarding.intro.skip")}
                        </Button>
                      </motion.div>
                    </div>
                  </div>

                  <motion.div {...introEntrance(0.24)} className="onboarding-cinematic-footer mt-5 flex items-center justify-center gap-4 text-center text-xs sm:gap-6">
                    {t("onboarding.intro.poweredBy")}
                  </motion.div>
                </motion.div>
              )}

              {stepId === "personalize" && (
                <OnboardingPersonalization
                  key="personalization-step"
                  reducedMotion={reducedMotion}
                  onBack={goBackPhase}
                  onSkip={goNextPhase}
                  onContinue={goNextPhase}
                  onSavingChange={setIsSavingPersonalization}
                />
              )}

              {activeLesson && lessonNumber !== undefined && (
                <OnboardingLesson
                  key={activeLesson.id}
                  stepNumber={lessonNumber}
                  title={t(`onboarding.tour.steps.${activeLesson.id}.title`)}
                  description={t(`onboarding.tour.steps.${activeLesson.id}.description`)}
                  features={activeLesson.icons.map((icon, index) => ({
                    icon,
                    label: t(`onboarding.tour.steps.${activeLesson.id}.bullet${index + 1}`),
                  }))}
                  preview={<activeLesson.Preview reducedMotion={reducedMotion} />}
                  reducedMotion={reducedMotion}
                  onBack={goBackFromTour}
                  onSkip={skipToFinal}
                  continueLabel={tourStepIndex === TOUR_STEP_DEFINITIONS.length - 1 ? t("onboarding.actions.finalWelcome") : undefined}
                  onContinue={goNextTourStep}
                />
              )}

              </AnimatePresence>
            )}
          </div>
        </div>
      </motion.section>
      </AnimatePresence>
    </motion.div>
    </MotionConfig>
  );
}
