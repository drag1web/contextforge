import { useEffect, useRef, useState } from "react";
import { motion, useIsPresent } from "framer-motion";

import scenePoster from "../../assets/onboarding/context-core-poster-60.webp";
import sceneVideo from "../../assets/onboarding/context-core-loop-60.mp4";
import "./OnboardingCinematic.css";

const VIDEO_CODEC = 'video/mp4; codecs="avc1.64002a"';
const ENTRANCE_EASE = [0.22, 1, 0.36, 1] as const;

async function supportsMotion(video: HTMLVideoElement) {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if ((memory !== undefined && memory <= 4) || !video.canPlayType(VIDEO_CODEC)) return false;
  const capabilities = await navigator.mediaCapabilities?.decodingInfo({
    type: "file",
    video: {
      contentType: VIDEO_CODEC,
      width: 1920,
      height: 1080,
      bitrate: 12_000_000,
      framerate: 60,
    },
  });
  return !capabilities || (capabilities.supported && capabilities.smooth && capabilities.powerEfficient);
}

interface OnboardingCinematicProps {
  revealed: boolean;
  reducedMotion: boolean;
}

export function OnboardingCinematic({ revealed, reducedMotion }: OnboardingCinematicProps) {
  const isPresent = useIsPresent();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [canAnimate, setCanAnimate] = useState(false);
  const [hasVideoFrame, setHasVideoFrame] = useState(false);
  const shouldLoad = revealed && !reducedMotion;
  const shouldPlay = shouldLoad && isPresent;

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

    let active = true;
    let presented = false;
    let playbackAttempt = 0;
    let callback: number | undefined;
    const stop = () => {
      playbackAttempt += 1;
      video.pause();
      if (callback !== undefined) video.cancelVideoFrameCallback(callback);
      callback = undefined;
    };
    const sync = () => {
      if (document.visibilityState !== "visible") {
        stop();
        return;
      }
      const attempt = ++playbackAttempt;
      void video.play().then(() => {
        if (!active || attempt !== playbackAttempt || video.paused || presented || callback !== undefined) return;
        callback = video.requestVideoFrameCallback(() => {
          callback = undefined;
          presented = true;
          setHasVideoFrame(true);
        });
      }).catch(() => {
        if (active && attempt === playbackAttempt && document.visibilityState === "visible") {
          setHasVideoFrame(false);
          setCanAnimate(false);
        }
      });
    };

    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", sync);
      stop();
    };
  }, [shouldPlay, canAnimate]);

  return (
    <motion.div
      aria-hidden="true"
      data-onboarding-cinematic
      className="onboarding-cinematic-scene"
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: revealed ? 1 : 0 }}
      exit={{ opacity: 0, transition: { duration: reducedMotion ? 0 : 0.28 } }}
      transition={{ duration: reducedMotion ? 0 : 0.85, ease: ENTRANCE_EASE }}
    >
      {revealed && (
        <img src={scenePoster} alt="" decoding="async" draggable={false} className="onboarding-cinematic-media" />
      )}
      <video
        ref={videoRef}
        src={shouldLoad && canAnimate ? sceneVideo : undefined}
        muted
        loop
        playsInline
        preload="none"
        disablePictureInPicture
        className="onboarding-cinematic-media"
        style={{ opacity: hasVideoFrame && shouldLoad && canAnimate ? 1 : 0 }}
        onError={() => {
          setHasVideoFrame(false);
          setCanAnimate(false);
        }}
      />
    </motion.div>
  );
}
