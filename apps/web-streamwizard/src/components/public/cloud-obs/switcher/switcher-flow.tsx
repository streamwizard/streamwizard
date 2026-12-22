"use client";

import { MotionConfig, motion } from "motion/react";
import { Footprints, RotateCcw, SlidersHorizontal } from "lucide-react";
import { FrozenTime, PlaceCards } from "@repo/obs-web/auto-switcher-place";
import { progressText, statusText } from "@repo/obs-web/auto-switcher-status-text";
import { EdgeLine, FanEdges, MergeEdges, TickDot, type EdgeTone } from "@/components/public/cloud-obs/switcher/flow-edges";
import { IngestNode, PhoneNode, SceneNode, SwitcherNode, TwitchNode } from "@/components/public/cloud-obs/switcher/flow-nodes";
import { BUFFERED_S } from "@/components/public/cloud-obs/switcher/switcher-engine";
import {
  useSwitcherDemo,
  useSwitcherViewport,
  type Phase,
  type SwitcherState,
} from "@/components/public/cloud-obs/switcher/switcher-demo-store";

/*
 * The auto switcher as a flow diagram: your phone feeds the ingest, the
 * switcher judges each second and routes OBS to the live scene or the
 * connection-lost scene, and Twitch shows the result. The signal wire changes
 * tone and speed with the sliders, the active route lights up as it switches.
 * The walk lives in switcher-demo-store; grab a slider and the signal is yours.
 */

const FLOW_LABEL =
  "Live diagram of the auto switcher. Your phone feeds the ingest, the switcher judges each second and routes OBS to the IRL or Connection Lost scene, and Twitch shows the result.";

/** Where the walk is, told as the walk the streamer is on. */
const WALK_STORY: Record<Phase, string> = {
  cruise: "Walking the open street. The picture is good.",
  dip: "Under a bridge. The signal dips and comes right back.",
  weak: "In a packed square. The bitrate drops and stays down.",
  blackout: "Into the tunnel. No picture gets out.",
  clearing: "Out the other side. The connection is good again.",
};

/** The headline over the diagram: the walk's story, or who is driving. */
function WalkBanner({ mode, phase }: { mode: "walk" | "manual"; phase: Phase }) {
  const walking = mode === "walk";
  const Icon = walking ? Footprints : SlidersHorizontal;
  return (
    <div className="mb-5 flex justify-center">
      <motion.p
        key={walking ? phase : "manual"}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.03] px-3.5 py-1.5 text-sm text-foreground"
      >
        <Icon className="h-3.5 w-3.5 shrink-0 text-purple-300" aria-hidden="true" />
        {walking ? WALK_STORY[phase] : "Walk paused. You drive the signal now."}
      </motion.p>
    </div>
  );
}

/** The tone the active route takes: being checked, on air, rough, or gone. */
const STATE_TONE: Record<SwitcherState, EdgeTone> = {
  startup: "amber",
  live: "emerald",
  degraded: "amber",
  offline: "red",
};

/**
 * Which scene card the route runs through: 0 IRL, 1 Connection Lost. The
 * two-scene model sends a rough link and a dead one to the same holding scene;
 * the tone still tells them apart.
 */
function sceneIndexFor(state: SwitcherState): number {
  return state === "live" ? 0 : 1;
}

/** Dash speed follows the bitrate, in tiers wide enough to rarely restart. */
function dashDuration(kbps: number): string {
  if (kbps >= 2500) return "[animation-duration:0.7s]";
  if (kbps >= 800) return "[animation-duration:1.2s]";
  return "[animation-duration:2s]";
}

const TOWARD_TONE: Record<string, EdgeTone> = { fallback: "amber", offline: "red", recover: "emerald" };

const COUNTDOWN_PILL: Record<EdgeTone, string> = {
  emerald: "border-emerald-400/40 bg-emerald-400/15 text-emerald-100",
  amber: "border-amber-400/40 bg-amber-400/15 text-amber-100",
  red: "border-red-500/40 bg-red-500/15 text-red-100",
  purple: "border-purple-400/40 bg-purple-400/15 text-purple-100",
};

/** The phone-to-ingest wire, with the "no picture" chip when it is cut. */
function SignalEdge({ tone, cut, durationClass }: { tone: EdgeTone; cut: boolean; durationClass: string }) {
  return (
    <div aria-hidden="true" className="relative mx-auto h-8 w-full max-w-40 lg:mx-0 lg:h-10 lg:max-w-none">
      <div className="hidden h-full w-full lg:block">
        <EdgeLine tone={tone} cut={cut} durationClass={durationClass} />
      </div>
      <div className="h-full w-full lg:hidden">
        <EdgeLine vertical tone={tone} cut={cut} durationClass={durationClass} />
      </div>
      {cut ? (
        <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[9px] tracking-wide whitespace-nowrap text-red-200">
          no picture
        </span>
      ) : null}
    </div>
  );
}

/** The ingest-to-switcher wire: one stats packet per second, also without a picture. */
function TickEdge({ tick, hasSample }: { tick: number; hasSample: boolean }) {
  return (
    <div aria-hidden="true" className="relative mx-auto h-8 w-full max-w-40 lg:mx-0 lg:h-10 lg:max-w-none">
      <div className="relative hidden h-full w-full lg:block">
        <EdgeLine tone="purple" />
        {hasSample ? <TickDot key={tick} /> : null}
      </div>
      <div className="relative h-full w-full lg:hidden">
        <EdgeLine vertical tone="purple" />
        {hasSample ? <TickDot key={tick} vertical /> : null}
      </div>
    </div>
  );
}

export function SwitcherFlow() {
  const {
    state,
    status,
    metrics,
    warning,
    absent,
    offlineAfter,
    restart,
    elapsed,
    mode,
    phase,
    signal,
    grabSignal,
    setSignal,
    notices,
    place,
    setPlace,
  } = useSwitcherDemo();
  const ref = useSwitcherViewport<HTMLDivElement>();

  const tone = STATE_TONE[state];
  const activeIndex = sceneIndexFor(state);
  const bad = metrics.filter((reading) => reading.bad).length;
  const signalTone: EdgeTone = signal.kbps <= 0 ? "red" : bad === 0 ? "emerald" : "amber";
  const feedCut = signal.kbps <= 0;
  const lastNotice = notices.length > 0 ? notices[notices.length - 1] : null;
  const progress = progressText(status);
  const countdownTone = TOWARD_TONE[status.progress?.toward ?? ""] ?? "purple";
  const line = statusText(status, 0);

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={ref}
        role="group"
        aria-label={FLOW_LABEL}
        className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5 lg:p-6"
      >
        <WalkBanner mode={mode} phase={phase} />

        <div className="flex flex-col lg:grid lg:grid-cols-[minmax(0,1.25fr)_2.5rem_auto_2.5rem_minmax(0,1.05fr)_3.5rem_minmax(0,1fr)_3.5rem_auto] lg:items-center">
          <PhoneNode
            mode={mode}
            signal={signal}
            metrics={metrics}
            onGrab={grabSignal}
            onChange={setSignal}
            onWalk={restart}
          />
          <SignalEdge tone={signalTone} cut={feedCut} durationClass={dashDuration(signal.kbps)} />
          <IngestNode absent={absent} offlineAfter={offlineAfter} />
          <TickEdge tick={elapsed} hasSample={elapsed > 0} />
          <SwitcherNode status={status} warning={warning} metrics={metrics} />
          <div className="relative">
            <div aria-hidden="true">
              <FanEdges activeIndex={activeIndex} tone={tone} />
            </div>
            {progress ? (
              <span
                aria-hidden="true"
                className={`absolute top-1/2 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full border px-2.5 py-1 font-mono text-[10px] tracking-wide whitespace-nowrap tabular-nums shadow-[0_0_12px_rgba(0,0,0,0.6)] backdrop-blur-sm ${COUNTDOWN_PILL[countdownTone]}`}
              >
                {progress.text.replace(/\.$/, "")}
              </span>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-2 lg:h-40 lg:grid-cols-1 lg:grid-rows-2 lg:gap-4">
            <SceneNode role="live" active={activeIndex === 0} tone={tone} />
            <SceneNode role="offline" active={activeIndex === 1} tone={tone} />
          </div>
          <div aria-hidden="true">
            <MergeEdges activeIndex={activeIndex} tone={tone} />
          </div>
          <TwitchNode notice={lastNotice} />
        </div>

        <div className="mt-6 space-y-4 border-t border-white/[0.06] pt-5">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {line.detail ?? "Your connection is good."}
              {warning ? " The warning source is on in the live scene." : ""}
              {mode === "walk" ? (
                <>
                  {" "}
                  <span className="tabular-nums">{elapsed} s</span> into the walk.
                </>
              ) : null}
            </p>
            <button
              type="button"
              onClick={restart}
              className="flex shrink-0 items-center gap-1.5 rounded-md border border-white/[0.1] px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:border-white/20 hover:text-foreground"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Walk it again
            </button>
          </div>
          <PlaceCards value={place} onChange={setPlace} />
          <div className="rounded-xl border border-white/[0.08]">
            <FrozenTime value={place} onChange={setPlace} />
          </div>
          <p className="text-xs text-muted-foreground">
            When your signal is gone, OBS still has about {BUFFERED_S} s of video to play. The switcher adds that to
            the wait, so it does not leave a picture that is still fine.
          </p>
        </div>
      </div>
    </MotionConfig>
  );
}
