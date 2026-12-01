import { useEffect, useRef, useState } from "react";
import { motion, useIsPresent } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import workspaceReadyPoster from "../../assets/onboarding/workspace-ready-poster.webp";
import workspaceReadyVideo from "../../assets/onboarding/workspace-ready-loop-60.mp4";
import { Button } from "../ui/Button";
import "./OnboardingFinalExperience.css";

const EASE = [0.22, 1, 0.36, 1] as const;
const VIDEO_CODEC = 'video/mp4; codecs="avc1.64002a"';

async function supportsMotion(video: HTMLVideoElement) {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if ((memory !== undefined && memory <= 4) || !video.canPlayType(VIDEO_CODEC)) return false;
  const capabilities = await navigator.mediaCapabilities?.decodingInfo({
    type: "file",
    video: {
      contentType: VIDEO_CODEC,
      width: 1920,
      height: 1080,
      bitrate: 5_000_000,
      framerate: 60,
    },
  });
  return !capabilities || (capabilities.supported && capabilities.smooth && capabilities.powerEfficient);
}

interface OnboardingFinalSceneProps {
  reducedMotion: boolean;
  leaving: boolean;
}

export function OnboardingFinalScene({ reducedMotion, leaving }: OnboardingFinalSceneProps) {
  const isPresent = useIsPresent();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [canAnimate, setCanAnimate] = useState(false);
  const [hasVideoFrame, setHasVideoFrame] = useState(false);
  const shouldLoad = !reducedMotion;
  const shouldPlay = shouldLoad && isPresent && !leaving;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !shouldLoad) return;

    let current = true;
    void supportsMotion(video).then((supported) => {
      if (current) setCanAnimate(supported);
    }).catch(() => {
      if (current) setCanAnimate(false);
    });
    return () => { current = false; };
  }, [shouldLoad]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !shouldPlay || !canAnimate) return;

    let playbackAttempt = 0;
    let presented = false;
    let frameCallback: number | undefined;
    const stop = () => {
      playbackAttempt += 1;
      if (frameCallback !== undefined) video.cancelVideoFrameCallback(frameCallback);
      frameCallback = undefined;
      video.pause();
    }

    const sync = () => {
      if (document.visibilityState !== "visible") {
        stop();
        return;
      }
      const attempt = ++playbackAttempt;
      void video.play().then(() => {
        if (attempt !== playbackAttempt || presented || frameCallback !== undefined) return;
        frameCallback = video.requestVideoFrameCallback(() => {
          frameCallback = undefined;
          presented = true;
          setHasVideoFrame(true);
        });
      }).catch(() => {
        if (attempt === playbackAttempt && document.visibilityState === "visible") {
          setHasVideoFrame(false);
          setCanAnimate(false);
        }
      });
    };

    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stop();
    };
  }, [shouldPlay, canAnimate]);

  return (
    <motion.div
      aria-hidden="true"
      className="onboarding-final-scene"
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: reducedMotion ? 0 : 0.22 } }}
      transition={{ duration: reducedMotion ? 0 : 1.35, ease: EASE }}
    >
      <img src={workspaceReadyPoster} alt="" draggable={false} decoding="async" />
      {shouldLoad && (
        <video
          ref={videoRef}
          src={canAnimate ? workspaceReadyVideo : undefined}
          muted
          loop
          playsInline
          preload="none"
          disablePictureInPicture
          style={{ opacity: hasVideoFrame && canAnimate ? 1 : 0 }}
          onError={() => {
            setHasVideoFrame(false);
            setCanAnimate(false);
          }}
        />
      )}
    </motion.div>
  );
}

interface OnboardingFinalExperienceProps {
  reducedMotion: boolean;
  onOpenWorkspace: () => void;
  onBack: () => void;
  onCloseSession: () => void;
}

export function OnboardingFinalExperience({
  reducedMotion,
  onOpenWorkspace,
  onBack,
  onCloseSession,
}: OnboardingFinalExperienceProps) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  function entrance(delay: number) {
    return {
      initial: reducedMotion ? false as const : { opacity: 0, y: 7 },
      animate: { opacity: 1, y: 0 },
      transition: { duration: reducedMotion ? 0 : 0.86, delay: reducedMotion ? 0 : delay, ease: EASE },
    };
  }

  return (
    <div className="onboarding-final-experience">
      <div className="onboarding-final-copy">
        <motion.p className="onboarding-final-status" {...entrance(0.20)}>
          {t("onboarding.final.eyebrow")}
        </motion.p>
        <motion.h1
          ref={heading}
          tabIndex={-1}
          className="cf-display-font onboarding-final-title"
          {...entrance(0.36)}
        >
          {t("onboarding.final.title")}
        </motion.h1>
        <motion.p className="onboarding-final-description" {...entrance(0.54)}>
          {t("onboarding.final.description")}
        </motion.p>
        <motion.div className="onboarding-final-actions" {...entrance(0.75)}>
          <Button variant="primary" type="button" className="onboarding-final-open" onClick={onOpenWorkspace}>
            {t("onboarding.final.openWorkspace")}
            <ArrowRight size={20} aria-hidden="true" />
          </Button>
          <button type="button" className="onboarding-final-back" onClick={onBack}>
            {t("onboarding.final.backToLearning")}
          </button>
          <button type="button" className="onboarding-final-close" onClick={onCloseSession}>
            {t("onboarding.actions.closeSession")}
          </button>
        </motion.div>
      </div>
      <motion.div
        className="onboarding-cinematic-footer flex items-center justify-center gap-4 text-center text-xs sm:gap-6"
        {...entrance(0.94)}
      >
        {t("onboarding.intro.poweredBy")}
      </motion.div>
    </div>
  );
}
