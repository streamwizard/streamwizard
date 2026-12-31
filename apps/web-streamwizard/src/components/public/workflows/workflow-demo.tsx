"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { Check, Volume2 } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { StepIcon } from "@/components/shared/workflows/step-icon";
import { useDemoTracking } from "@/components/public/analytics/use-demo-tracking";
import { BOT, DemoChat, type DemoChatLine } from "@/components/public/common/demo-chat";
import { DemoButton, DemoFrame } from "@/components/public/common/demo-frame";
import { fallbackClipCards } from "@/components/public/home/demo-data";
import { SceneClip } from "@/components/public/home/obs/scene-clip";
import { type DemoOverlay, type DemoStep, demoScenarios } from "./demo-scenarios";

/*
 * Set something off and watch the steps, the chat and the stream react. The
 * first paint is a raid that already ran, so there is something to read before
 * anybody clicks, and without JavaScript.
 */

const STEP_MS = 850;
const FIRST_DEATHS = 13;
const CLIP = fallbackClipCards[0]!;

function StepRow({ step, state }: { step: DemoStep; state: "done" | "busy" | "waiting" }) {
  return (
    <li
      className={cn(
        "flex items-center gap-3 rounded-xl border p-3 transition-colors duration-300",
        state === "waiting" ? "border-white/[0.06] text-muted-foreground" : "border-white/[0.1] bg-white/[0.04]",
        state === "busy" && "border-purple-400/50 bg-purple-500/10",
      )}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.07]">
        <StepIcon name={step.icon} className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{step.label}</span>
        <span className="block text-xs text-muted-foreground">{step.detail}</span>
      </span>
      {state === "done" && <Check className="size-4 shrink-0 text-emerald-400" aria-label="Done" />}
    </li>
  );
}

function OverlayCard({ overlay }: { overlay: DemoOverlay }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      className="absolute right-4 bottom-4 overflow-hidden rounded-xl bg-black/75 text-white shadow-lg"
    >
      {overlay.kind === "clip" ? (
        <>
          <Image src={CLIP.thumbnailUrl} alt="" width={208} height={117} unoptimized className="aspect-video w-36 object-cover sm:w-52" />
          <p className="px-3 py-2 text-xs font-semibold sm:text-sm">{overlay.caption}</p>
        </>
      ) : (
        <p className="flex items-center gap-2.5 px-4 py-3 text-sm font-semibold">
          <Volume2 className="size-5 text-[#b89dff]" aria-hidden="true" />
          {overlay.caption}
        </p>
      )}
    </motion.div>
  );
}

export function WorkflowDemo({ cdnUrl }: { cdnUrl: string }) {
  const track = useDemoTracking("workflow");
  const [picked, setPicked] = useState("raid");
  const [deaths, setDeaths] = useState(FIRST_DEATHS);
  /** Goes up with every press, so pressing the same one again starts over. */
  const [run, setRun] = useState(0);
  const [done, setDone] = useState(Number.POSITIVE_INFINITY);

  const scenarios = demoScenarios(deaths);
  const scenario = scenarios.find(({ id }) => id === picked)!;
  const total = scenario.steps.length;

  useEffect(() => {
    if (done >= total) return;
    const timer = setTimeout(() => setDone((now) => now + 1), STEP_MS);
    return () => clearTimeout(timer);
  }, [done, total, run]);

  const start = (id: string) => {
    track(id);
    if (id === "death") setDeaths((now) => now + 1);
    setPicked(id);
    setRun((now) => now + 1);
    setDone(0);
  };

  const finished = scenario.steps.slice(0, done);
  const lines: DemoChatLine[] = [
    { id: "before-1", name: "toastcrumb", color: "#a970ff", text: "one more round. he said that an hour ago" },
    { id: "before-2", name: "bitrate_gremlin", color: "#1E90FF", text: "drink some water btw" },
    { id: `${run}-start`, ...scenario.opening },
    ...finished.flatMap(({ says, notice }, index): DemoChatLine[] => [
      ...(says ? [{ id: `${run}-says-${index}`, ...BOT, text: says }] : []),
      ...(notice ? [{ id: `${run}-notice-${index}`, name: "", text: notice, isNotice: true }] : []),
    ]),
  ];
  const overlay = finished.findLast((step) => step.overlay)?.overlay;

  return (
    <MotionConfig reducedMotion="user">
      <DemoFrame label="Demo. Pick something that happens on your stream.">
        <div role="group" aria-label="What happens" className="flex flex-wrap gap-2 border-b border-white/[0.08] p-4">
          {scenarios.map(({ id, button }) => (
            <DemoButton key={id} pressed={picked === id} onClick={() => start(id)}>
              {button}
            </DemoButton>
          ))}
        </div>

        <div className="grid lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
          <div className="border-b border-white/[0.08] p-4 lg:min-h-[26rem] lg:border-r lg:border-b-0">
            <p className="text-xs text-muted-foreground">When this happens</p>
            <p className="mt-2 flex items-center gap-3 rounded-xl border border-purple-400/30 bg-purple-500/10 p-3 text-sm font-medium">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-purple-500/20 text-purple-200">
                <StepIcon name={scenario.trigger.icon} className="size-4" />
              </span>
              {scenario.trigger.label}
            </p>
            <p className="mt-4 text-xs text-muted-foreground">Do this</p>
            <ol className="mt-2 space-y-2">
              {scenario.steps.map((step, index) => (
                <StepRow key={`${picked}-${index}`} step={step} state={index < done ? "done" : index === done ? "busy" : "waiting"} />
              ))}
            </ol>
          </div>

          <div className="grid min-w-0 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:grid-cols-1 lg:grid-rows-[auto_1fr] xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] xl:grid-rows-1">
            <div className="relative aspect-video min-w-0 overflow-hidden bg-[linear-gradient(160deg,#1b2440_0%,#2a1c3d_55%,#12161f_100%)] xl:aspect-auto">
              <SceneClip scene="IRL" active cdnUrl={cdnUrl} />
              <p className="absolute top-3 left-3 rounded bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">LIVE</p>
              <AnimatePresence>{overlay && <OverlayCard key={`${run}-${overlay.kind}`} overlay={overlay} />}</AnimatePresence>
            </div>
            <DemoChat lines={lines} className="h-56 border-t border-white/[0.08] md:h-auto md:min-h-56 md:border-t-0 md:border-l lg:border-l-0 xl:border-l" />
          </div>
        </div>
      </DemoFrame>
    </MotionConfig>
  );
}
