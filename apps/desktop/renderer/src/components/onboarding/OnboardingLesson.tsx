import { motion } from "framer-motion";
import { ArrowLeft, ArrowRight, type LucideIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/Button";
import "./OnboardingLesson.css";

interface OnboardingLessonProps {
  stepNumber: number;
  title: string;
  description: string;
  features: ReadonlyArray<{ icon: LucideIcon; label: string }>;
  preview: ReactNode;
  reducedMotion: boolean;
  continueLabel?: string;
  onBack: () => void;
  onSkip: () => void;
  onContinue: () => void;
}

export function OnboardingLesson({
  stepNumber, title, description, features, preview, reducedMotion, continueLabel, onBack, onSkip, onContinue,
}: OnboardingLessonProps) {
  const { t } = useTranslation();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  function entrance(delay: number) {
    return {
      initial: reducedMotion ? false as const : { opacity: 0, y: 8 },
      animate: { opacity: 1, y: 0 },
      transition: {
        delay: reducedMotion ? 0 : delay,
        duration: reducedMotion ? 0 : 0.55,
        ease: [0.22, 1, 0.36, 1] as const,
      },
    };
  }

  return (
    <div className="onboarding-cinematic-layout onboarding-lesson relative w-full" data-onboarding-lesson={stepNumber}>
      <div className="onboarding-lesson-grid">
        <div className="min-w-0">
          <motion.div {...entrance(0)}>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="cf-display-font onboarding-cinematic-heading onboarding-lesson-heading text-white"
            >
              {title}
            </h1>
            <p className="onboarding-lesson-description mt-5 max-w-[35rem] text-neutral-200">{description}</p>
          </motion.div>

          <motion.ul {...entrance(0.09)} className="mt-7 grid gap-3 sm:mt-9">
            {features.map(({ icon: Icon, label }) => (
              <li key={label} className="flex items-center gap-3.5 text-base font-medium text-neutral-200">
                <span className="onboarding-lesson-feature-icon" aria-hidden="true">
                  <Icon size={19} strokeWidth={1.6} />
                </span>
                <span>{label}</span>
              </li>
            ))}
          </motion.ul>

          <motion.div {...entrance(0.15)} className="onboarding-lesson-actions mt-8 flex flex-wrap items-center gap-2.5 sm:mt-10">
            <Button type="button" variant="ghost" onClick={onBack}>
              <ArrowLeft size={15} aria-hidden="true" />
              {t("onboarding.actions.back")}
            </Button>
            <Button type="button" variant="secondary" onClick={onSkip}>{t("onboarding.actions.skipLearning")}</Button>
            <Button type="button" variant="primary" onClick={onContinue}>
              {continueLabel ?? t("onboarding.actions.continue")}
              <ArrowRight size={15} aria-hidden="true" />
            </Button>
          </motion.div>
        </div>
        <div className="min-w-0">{preview}</div>
      </div>

      <motion.div {...entrance(0.2)} className="onboarding-cinematic-footer relative mt-5 flex items-center justify-center gap-4 text-center text-xs sm:gap-6">
        {t("onboarding.intro.poweredBy")}
      </motion.div>
    </div>
  );
}
