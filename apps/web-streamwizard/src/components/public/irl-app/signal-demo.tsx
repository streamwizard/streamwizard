"use client";

import { useState } from "react";
import { EyeOff, Signal, Wifi } from "lucide-react";
import { useDemoTracking } from "@/components/public/analytics/use-demo-tracking";
import { DemoButton, DemoFrame } from "@/components/public/common/demo-frame";
import { SceneClip } from "@/components/public/home/obs/scene-clip";
import { ConnectionLostOverlay, useOverlayTick } from "@/components/public/home/overlays/away-overlays";

/*
 * Take a phone's connections away and see what viewers see. No speeds or
 * delays in it: those depend on the network, and the app isn't released.
 */

type Picture = "camera" | "privacy" | "fallback";

const SAYS: Record<Picture, string> = {
  camera: "",
  privacy: "Camera hidden, mic muted. Your channel is still live.",
  fallback: "No signal at all. Your channel stays live on your fallback scene, and the camera comes back when the signal does.",
};

function status(wifi: boolean, mobile: boolean): string {
  if (wifi && mobile) return "Both connections carry the stream together.";
  return `${wifi ? "Mobile data" : "Wi-Fi"} is gone. ${wifi ? "Wi-Fi" : "Mobile data"} carries on alone.`;
}

/** Counts from the moment the signal went, so it starts at zero each time. */
function Fallback() {
  return <ConnectionLostOverlay tick={useOverlayTick(true)} />;
}

export function SignalDemo({ cdnUrl }: { cdnUrl: string }) {
  const track = useDemoTracking("irl_app");
  const [wifi, setWifi] = useState(true);
  const [mobile, setMobile] = useState(true);
  const [isPrivate, setPrivate] = useState(false);
  const picture: Picture = !wifi && !mobile ? "fallback" : isPrivate ? "privacy" : "camera";

  const toggle = (action: string, set: (to: (now: boolean) => boolean) => void) => () => {
    track(action);
    set((now) => !now);
  };

  return (
    <DemoFrame label="Demo of the idea, not the app itself. This is what viewers see.">
      <div className="@container relative aspect-video overflow-hidden bg-[linear-gradient(160deg,#1b2440_0%,#2a1c3d_55%,#12161f_100%)]">
        <SceneClip scene="IRL" active cdnUrl={cdnUrl} />
        {picture === "privacy" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0f1018]">
            <EyeOff className="size-8 text-purple-300 sm:size-12" aria-hidden="true" />
            <p className="text-lg font-semibold sm:text-2xl">Privacy screen</p>
          </div>
        )}
        {picture === "fallback" && (
          <div className="absolute inset-0">
            <Fallback />
          </div>
        )}
        <p className="absolute top-3 left-3 rounded bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">LIVE</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.08] p-4">
        <DemoButton pressed={wifi} onClick={toggle("wifi", setWifi)}>
          <Wifi className="size-4" aria-hidden="true" /> Wi-Fi
        </DemoButton>
        <DemoButton pressed={mobile} onClick={toggle("mobile_data", setMobile)}>
          <Signal className="size-4" aria-hidden="true" /> Mobile data
        </DemoButton>
        <DemoButton pressed={isPrivate} onClick={toggle("privacy", setPrivate)}>
          <EyeOff className="size-4" aria-hidden="true" /> Privacy screen
        </DemoButton>
      </div>
      <p role="status" className="min-h-16 px-4 pb-4 text-sm text-muted-foreground sm:min-h-0">
        {SAYS[picture] || status(wifi, mobile)}
      </p>
    </DemoFrame>
  );
}
