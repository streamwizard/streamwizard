import { AUTO_SWITCHER_CHAT_TEMPLATE_DEFAULTS } from "@repo/schemas/auto-switcher/constants";
import type { AutoSwitcherSettings } from "@repo/schemas/auto-switcher/settings";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";

/*
 * The walk the cloud OBS page simulates, and the rules it is judged by. Pure
 * on purpose: no React in here, so it can be read and tested without a
 * browser. switcher-demo-store wraps it in a provider.
 *
 * A small form of the switcher's stream health (design §17.4): each second is
 * judged alone. A frame rate under the lowest, or more lost packets than the
 * most, is a bad second. Bad time adds up while bad and drains at half speed
 * while good; good time adds up while good and drains at double speed while
 * bad. The frozen time (fallback_after_s) of bad time switches scene, the
 * back time (recover_after_s, startup_after_s for a new stream) of good time
 * switches back. Bitrate is not judged: this demo sender reports its frame
 * rate, so a blocky picture that still moves stays live. A bitrate of 0 is no
 * picture at all: that adds no bad time, and after the stream delay plus the
 * extra wait (offline_grace_s) the connection-lost scene goes on. The
 * shortest time on a scene (min_scene_time_s) holds back only the way back.
 *
 * shortcut: leaves out the longer wait when it keeps dropping and the exit
 * margins; add them if the demo ever shows a flapping stream.
 *
 * The settings come from @repo/schemas/auto-switcher/constants through the
 * place cards, so the page cannot show a number the product does not ship.
 */

export const TICK_MS = 1000;

/** The stream delay this demo runs with. Real streams bring their own. */
export const DEMO_DELAY_S = 2;

export type MetricKey = "fps" | "bitrate" | "drop";
export type SwitcherState = "startup" | "live" | "degraded" | "offline";
export type NoticeKind = "degraded" | "offline" | "recovered";

/** One second of what the phone sends. kbps 0 means no picture. */
export interface Sample {
  fps: number;
  kbps: number;
  drop: number;
}

/*
 * Which stretch of the walk we are in. The engine's state decides when to move
 * on, so the walk fits whichever place is picked. Three kinds of bad stretch
 * take turns: a blocky picture that keeps moving (no switch), a choppy one
 * (switch and back), and no picture at all (connection lost and back).
 */
export type Phase = "cruise" | "blocky" | "choppy" | "blackout" | "clearing";

export interface Notice {
  id: number;
  kind: NoticeKind;
  text: string;
  /** Seconds into the walk, so the feed reads as a timeline. */
  at: number;
}

export interface Engine {
  t: number;
  phase: Phase;
  phaseT: number;
  state: SwitcherState;
  stateT: number;
  /** Seconds on the scene now on air (live, or the connection-lost scene). */
  sceneT: number;
  /** This second's picture, null while there is none. */
  sample: Sample | null;
  /** The last second with a picture, for notices sent while it is gone. */
  lastSample: Sample | null;
  /** Bad and good time in seconds (half seconds when draining). */
  bad: number;
  good: number;
  /** Seconds without a picture. */
  absent: number;
  /** A new stream checks for startup_after_s; one that was lost, for recover_after_s. */
  fromGone: boolean;
  /** The warning source: on after 2 s of bad time, off after 5 s without any. */
  warning: boolean;
  calm: number;
  /** Chat is owed an all-clear only once it has heard about a problem. */
  owed: boolean;
  notices: Notice[];
  nextNoticeId: number;
  /** Completed laps, so the bad stretches take turns. */
  cycle: number;
}

const WARNING_SHOW_S = 2;
const WARNING_HIDE_S = 5;

/*
 * The two-scene model: Live plus Connection Lost. A bad connection and a lost
 * one land on the same scene, what the product does when no bad-connection
 * scene is set.
 */
export const SCENE_NAMES = {
  live: "IRL",
  offline: "Connection Lost",
} as const;

/*
 * Deterministic jitter. Math.random would paint a different first frame on
 * the server than in the browser; seeded off the tick, it is the same walk
 * every time.
 */
function wobble(seed: number, spread: number): number {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return (x - Math.floor(x)) * spread;
}

/** What the phone sends this second. */
function nextSample(phase: Phase, t: number): Sample {
  if (phase === "blackout") return { fps: 0, kbps: 0, drop: 0 };
  if (phase === "blocky") {
    // Under the trees: the bitrate sags, the picture gets blocky but moves.
    return { fps: 30, kbps: Math.round(300 + wobble(t, 150)), drop: Number(wobble(t + 17, 0.4).toFixed(1)) };
  }
  if (phase === "choppy") {
    // In the crowd: frames stop arriving. Under every place's lowest frame rate.
    return {
      fps: Math.round(2 + wobble(t, 5)),
      kbps: Math.round(600 + wobble(t + 5, 400)),
      drop: Number((1 + wobble(t + 11, 2)).toFixed(1)),
    };
  }
  return {
    fps: 30,
    kbps: Math.round(4400 + wobble(t, 2400)),
    drop: Number(wobble(t + 11, 0.2).toFixed(1)),
  };
}

export function initialEngine(): Engine {
  return {
    t: 0,
    phase: "cruise",
    phaseT: 0,
    // A new stream is checked before it goes on the live scene.
    state: "startup",
    stateT: 0,
    // OBS has been on its scene for a while when the stream starts.
    sceneT: Number.POSITIVE_INFINITY,
    sample: null,
    lastSample: null,
    bad: 0,
    good: 0,
    absent: 0,
    fromGone: false,
    warning: false,
    calm: 0,
    owed: false,
    notices: [],
    nextNoticeId: 0,
    cycle: 0,
  };
}

/** Which signals make this second bad. A limit of 0 is off; bitrate is not judged here. */
export function badSignals(sample: Sample, s: AutoSwitcherSettings): Record<MetricKey, boolean> {
  return {
    fps: sample.kbps > 0 && s.min_fps > 0 && sample.fps < s.min_fps,
    bitrate: false,
    drop: sample.kbps > 0 && s.max_drop_pct > 0 && sample.drop > s.max_drop_pct,
  };
}

function backAfter(state: SwitcherState, fromGone: boolean, s: AutoSwitcherSettings): number {
  return state === "startup" && !fromGone ? s.startup_after_s : s.recover_after_s;
}

/**
 * The countdown, shaped like the status's `progress`, so the page can say it
 * in the product's own words (progressText).
 */
export function progressOf(e: Engine, s: AutoSwitcherSettings): NonNullable<AutoSwitcherStatus["progress"]> {
  const p = (toward: "fallback" | "offline" | "recover", elapsed: number, needed: number) => ({
    toward,
    elapsed_ms: elapsed * 1000,
    needed_ms: needed * 1000,
  });
  if (e.absent > 0 && e.state !== "offline") return p("offline", e.absent, DEMO_DELAY_S + s.offline_grace_s);
  if ((e.state === "startup" || e.state === "live") && e.bad > 0) return p("fallback", e.bad, s.fallback_after_s);
  if (e.state === "startup" || e.state === "degraded") {
    // The way back waits for both the good time and the shortest time on a scene.
    const needed = backAfter(e.state, e.fromGone, s);
    const left = Math.max(needed - e.good, s.min_scene_time_s - e.sceneT, 0);
    return p("recover", needed - Math.min(left, needed), needed);
  }
  return { toward: null, elapsed_ms: 0, needed_ms: 0 };
}

function render(template: string, sample: Sample | null, scene: string): string {
  // The demo sends no ping; the notice shows a typical one.
  return template
    .replaceAll("{bitrate}", sample ? String(Math.round(sample.kbps)) : "?")
    .replaceAll("{rtt}", "80")
    .replaceAll("{loss}", sample ? sample.drop.toFixed(1) : "?")
    .replaceAll("{scene}", scene);
}

/** How long the walk stays in a state before the next stretch. */
const PHASE_HOLD = { cruise: 8, blocky: 6, choppy: 3, blackout: 3, clearing: 3 } as const;
/** A backstop, not a schedule. */
const PHASE_CEILING = 90;
const BAD_STRETCHES: Phase[] = ["blocky", "choppy", "blackout"];

function nextPhase(phase: Phase, phaseT: number, state: SwitcherState, stateT: number, cycle: number): Phase {
  const stuck = phaseT >= PHASE_CEILING;
  if (phase === "cruise") return phaseT < PHASE_HOLD.cruise ? "cruise" : BAD_STRETCHES[cycle % 3]!;
  if (phase === "blocky") return phaseT >= PHASE_HOLD.blocky ? "clearing" : "blocky";
  if (phase === "choppy") return (state === "degraded" && stateT >= PHASE_HOLD.choppy) || stuck ? "clearing" : "choppy";
  if (phase === "blackout") {
    return (state === "offline" && stateT >= PHASE_HOLD.blackout) || stuck ? "clearing" : "blackout";
  }
  return (state === "live" && stateT >= PHASE_HOLD.clearing) || stuck ? "cruise" : "clearing";
}

export function step(prev: Engine, s: AutoSwitcherSettings, manual?: Sample | null): Engine {
  const t = prev.t + 1;
  const sample = manual ?? nextSample(prev.phase, t);
  let { bad, good, absent, state, fromGone, warning, calm } = prev;
  let notice: NoticeKind | null = null;

  if (sample.kbps <= 0) {
    // No picture adds no bad time: a total outage gives one switch.
    absent += 1;
    if (state !== "offline" && absent >= DEMO_DELAY_S + s.offline_grace_s) {
      state = "offline";
      bad = 0;
      good = 0;
      warning = false;
      notice = "offline";
    }
  } else {
    absent = 0;
    if (state === "offline") {
      state = "startup";
      fromGone = true;
      bad = 0;
      good = 0;
    }
    const isBad = Object.values(badSignals(sample, s)).some(Boolean);
    bad = isBad ? bad + 1 : Math.max(0, bad - 0.5);
    good = isBad ? Math.max(0, good - 2) : good + 1;
    calm = isBad ? 0 : calm + 1;

    if ((state === "startup" || state === "live") && bad >= s.fallback_after_s) {
      state = "degraded";
      good = 0;
      warning = false;
      notice = "degraded";
    } else if (
      (state === "startup" || state === "degraded") &&
      good >= backAfter(state, fromGone, s) &&
      prev.sceneT + 1 >= s.min_scene_time_s
    ) {
      state = "live";
      bad = 0;
      fromGone = false;
      notice = "recovered";
    } else if (state === "live") {
      if (!warning && bad >= WARNING_SHOW_S) warning = true;
      else if (warning && calm >= WARNING_HIDE_S) warning = false;
    }
  }

  const stateT = state !== prev.state ? 0 : prev.stateT + 1;
  const sceneT = (state === "live") !== (prev.state === "live") ? 0 : prev.sceneT + 1;
  const picture = sample.kbps > 0 ? sample : null;
  const lastSample = picture ?? prev.lastSample;

  let { notices, nextNoticeId, owed } = prev;
  // Chat only hears "back live" if it heard about a problem first.
  if (notice === "recovered" && !owed) notice = null;
  if (notice) {
    const scene = notice === "recovered" ? SCENE_NAMES.live : SCENE_NAMES.offline;
    const text = render(AUTO_SWITCHER_CHAT_TEMPLATE_DEFAULTS[notice], lastSample, scene);
    notices = [...notices, { id: nextNoticeId, kind: notice, text, at: t }].slice(-6);
    nextNoticeId += 1;
    owed = notice !== "recovered";
  }

  // The walk waits where it was while the visitor drives.
  const phase = manual == null ? nextPhase(prev.phase, prev.phaseT + 1, state, stateT, prev.cycle) : prev.phase;

  return {
    t,
    phase,
    cycle: phase === "cruise" && prev.phase === "clearing" ? prev.cycle + 1 : prev.cycle,
    phaseT: manual != null ? prev.phaseT : phase === prev.phase ? prev.phaseT + 1 : 0,
    state,
    stateT,
    sceneT,
    sample: picture,
    lastSample,
    bad,
    good,
    absent,
    fromGone,
    warning,
    calm,
    owed,
    notices,
    nextNoticeId,
  };
}
