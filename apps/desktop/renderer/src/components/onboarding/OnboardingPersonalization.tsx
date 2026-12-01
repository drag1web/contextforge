import { motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Check, HardDrive, LockKeyhole, Settings2, UserRound } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { getAppSettings, updateDesktopPreferences } from "../../api/client";
import i18n, { resolveAppLanguage } from "../../i18n";
import type { AppSettings } from "../../types";
import { AiToolLogo } from "../ai/AiToolLogo";
import { TARGET_TOOL_OPTIONS } from "../ai/aiToolOptions";
import { Button } from "../ui/Button";
import { HorizontalSlidingSelector } from "../ui/SlidingSelectors";
import "./OnboardingPersonalization.css";

const LANGUAGES = [
  { value: "ru", label: "Русский" },
  { value: "en", label: "English" },
] as const;

const BENEFITS = [
  { id: "storage", Icon: HardDrive },
  { id: "privacy", Icon: LockKeyhole },
  { id: "account", Icon: UserRound },
] as const;

const ENTRANCE_EASE = [0.22, 1, 0.36, 1] as const;

type Preferences = Pick<AppSettings, "language" | "defaultTargetTool">;

interface OnboardingPersonalizationProps {
  reducedMotion: boolean;
  onBack: () => void;
  onSkip: () => void;
  onContinue: () => void;
  onSavingChange: (saving: boolean) => void;
}

export function OnboardingPersonalization({
  reducedMotion,
  onBack,
  onSkip,
  onContinue,
  onSavingChange,
}: OnboardingPersonalizationProps) {
  const { t } = useTranslation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const languageBeforePreview = useRef<string | null>(null);
  const agentGroup = useId();
  const [stored, setStored] = useState<Preferences | null>(null);
  const [draft, setDraft] = useState<Partial<Preferences>>({});
  const [error, setError] = useState<"load" | "save" | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void getAppSettings().then(
      ({ language, defaultTargetTool }) => {
        if (active) setStored({ language, defaultTargetTool });
      },
      () => {
        if (active) setError("load");
      },
    );
    return () => { active = false; };
  }, [loadAttempt]);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
    return () => {
      if (languageBeforePreview.current !== null) {
        void i18n.changeLanguage(languageBeforePreview.current);
      }
    };
  }, []);

  function chooseLanguage(language: (typeof LANGUAGES)[number]["value"]) {
    languageBeforePreview.current ??= i18n.language;
    setDraft((current) => ({ ...current, language }));
    // Preview immediately. The application's saved locale is applied through its settings event on Continue.
    void i18n.changeLanguage(language);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!stored || saving) return;

    const changes: Partial<Preferences> = {};
    if (draft.language && draft.language !== stored.language) changes.language = draft.language;
    if (draft.defaultTargetTool && draft.defaultTargetTool !== stored.defaultTargetTool) {
      changes.defaultTargetTool = draft.defaultTargetTool;
    }
    if (Object.keys(changes).length === 0) {
      onContinue();
      return;
    }

    setSaving(true);
    onSavingChange(true);
    setError(null);
    try {
      const settings = await updateDesktopPreferences(changes);
      languageBeforePreview.current = null;
      window.dispatchEvent(new CustomEvent("contextforge:settings-updated", { detail: settings }));
      onContinue();
    } catch {
      setError("save");
    } finally {
      onSavingChange(false);
      setSaving(false);
    }
  }

  function entrance(delay: number) {
    return {
      initial: reducedMotion ? false as const : { opacity: 0, y: 8 },
      animate: { opacity: 1, y: 0 },
      transition: { duration: reducedMotion ? 0 : 0.55, delay: reducedMotion ? 0 : delay, ease: ENTRANCE_EASE },
    };
  }

  const activeLanguage = stored ? resolveAppLanguage(draft.language ?? stored.language) : null;
  const activeAgent = draft.defaultTargetTool ?? stored?.defaultTargetTool;
  const controlsDisabled = !stored || saving;

  return (
    <motion.div
      data-onboarding-personalization
      className="onboarding-cinematic-layout onboarding-personalization relative w-full"
      exit={{ opacity: 0, transition: { duration: reducedMotion ? 0 : 0.18 } }}
    >
      <div className="onboarding-personalization-grid">
        <div className="min-w-0">
          <motion.div {...entrance(0)}>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="cf-display-font onboarding-cinematic-heading onboarding-personalization-heading text-white outline-none"
            >
              {t("onboarding.personalization.title")}
            </h1>
            <p className="onboarding-personalization-description mt-5 max-w-[34rem] text-neutral-200">
              {t("onboarding.personalization.description")}
            </p>
          </motion.div>

          <motion.ul {...entrance(0.1)} className="mt-8 grid gap-4 sm:mt-10">
            {BENEFITS.map(({ id, Icon }) => (
              <li key={id} className="flex items-center gap-3.5">
                <span className="onboarding-personalization-icon">
                  <Icon size={19} strokeWidth={1.6} aria-hidden="true" />
                </span>
                <div>
                  <p className="text-base font-semibold text-white">{t(`onboarding.personalization.benefits.${id}.title`)}</p>
                  <p className="mt-0.5 text-base leading-snug text-neutral-300">{t(`onboarding.personalization.benefits.${id}.description`)}</p>
                </div>
              </li>
            ))}
          </motion.ul>
        </div>

        <motion.form
          {...entrance(0.14)}
          className="onboarding-personalization-panel"
          aria-busy={(!stored && !error) || saving}
          onSubmit={save}
        >
          <div className="mb-7 flex items-center gap-3">
            <span className="onboarding-personalization-icon">
              <Settings2 size={20} strokeWidth={1.6} aria-hidden="true" />
            </span>
            <h2 className="text-xl font-semibold tracking-tight text-white">
              {t("onboarding.personalization.settings")}
            </h2>
          </div>

          <div className="mb-6">
            <p className="mb-2 text-[.9375rem] font-medium text-neutral-200">
              {t("onboarding.personalization.language")}
            </p>
            <HorizontalSlidingSelector
              items={LANGUAGES}
              activeIndex={LANGUAGES.findIndex(({ value }) => value === activeLanguage)}
              getItemKey={({ value }) => value}
              onSelect={({ value }) => chooseLanguage(value)}
              renderItem={({ label }) => label}
              isItemDisabled={() => controlsDisabled}
              ariaLabel={t("onboarding.personalization.language")}
              itemClassName="min-h-10 rounded-xl px-2 text-sm font-semibold focus-visible:outline focus-visible:-outline-offset-2"
            />
          </div>

          <fieldset className="min-w-0" disabled={controlsDisabled}>
            <legend className="mb-2 text-[.9375rem] font-medium text-neutral-200">
              {t("onboarding.personalization.agent")}
            </legend>
            <div className="onboarding-personalization-agents">
              {TARGET_TOOL_OPTIONS.map(({ value, label }) => (
                <label key={value} className="onboarding-personalization-agent">
                  <input
                    className="sr-only"
                    type="radio"
                    name={agentGroup}
                    value={value}
                    checked={value === activeAgent}
                    onChange={() => setDraft((current) => ({ ...current, defaultTargetTool: value }))}
                  />
                  <span className="onboarding-personalization-agent-option">
                    <AiToolLogo tool={value} tone="monochrome" size="md" />
                    <span>{value === "generic" ? t("onboarding.personalization.universal") : label}</span>
                    <Check size={14} strokeWidth={2} aria-hidden="true" />
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="my-6 flex items-start gap-2 text-sm leading-5 text-neutral-300" aria-live="polite">
            <LockKeyhole size={14} strokeWidth={1.6} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              {t(error === "load" ? "onboarding.personalization.loadError"
                : error === "save" ? "onboarding.personalization.saveError"
                : stored ? "onboarding.personalization.savedLocally" : "onboarding.personalization.loading")}
              {error === "load" && (
                <button
                  type="button"
                  className="ml-2 font-medium text-white underline underline-offset-4"
                  onClick={() => {
                    setError(null);
                    setLoadAttempt((current) => current + 1);
                  }}
                >
                  {t("onboarding.personalization.retry")}
                </button>
              )}
            </div>
          </div>

          <div className="onboarding-personalization-actions flex flex-wrap items-center gap-2 border-t border-white/10 pt-5">
            <Button type="button" variant="ghost" onClick={onBack} disabled={saving} className="mr-auto">
              <ArrowLeft size={15} aria-hidden="true" />
              {t("onboarding.actions.back")}
            </Button>
            <Button type="button" variant="secondary" onClick={onSkip} disabled={saving}>
              {t("onboarding.intro.skip")}
            </Button>
            <Button type="submit" variant="primary" disabled={controlsDisabled}>
              {t(saving ? "onboarding.personalization.saving" : "onboarding.actions.continue")}
              <ArrowRight size={15} aria-hidden="true" />
            </Button>
          </div>
        </motion.form>
      </div>

      <motion.div {...entrance(0.2)} className="onboarding-cinematic-footer mt-5 flex items-center justify-center gap-4 text-center text-xs sm:gap-6">
        {t("onboarding.intro.poweredBy")}
      </motion.div>
    </motion.div>
  );
}
