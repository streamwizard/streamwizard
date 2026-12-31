"use client";

import { useEffect, useRef, useState } from "react";
import { sceneVideoUrl } from "@/components/public/home/obs/obs-demo-data";

/**
 * A scene's real clip from the CDN, laid over whatever that scene draws. The
 * drawing shows until the first frame arrives and takes over for good if the
 * clip fails to load, so a scene with no clip (or a missing upload) still has
 * a preview. The clip only plays while the window is on screen, so the page
 * does not keep decoding video nobody can see.
 */
export function SceneClip({ scene, active, cdnUrl }: { scene: string; active: boolean; cdnUrl: string }) {
  const src = sceneVideoUrl(scene, cdnUrl);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (active) {
      // Muted autoplay is allowed everywhere; the catch is for the odd browser
      // that still says no, where the drawn scene is the whole preview.
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [active]);

  if (!src || failed) return null;

  return (
    <video
      ref={videoRef}
      src={src}
      muted
      loop
      playsInline
      autoPlay={active}
      preload={active ? "auto" : "metadata"}
      onError={() => setFailed(true)}
      aria-hidden
      className="absolute inset-0 h-full w-full object-cover"
    />
  );
}
