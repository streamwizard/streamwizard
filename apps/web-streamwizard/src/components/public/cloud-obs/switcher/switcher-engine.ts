import { AUTO_SWITCHER_CHAT_TEMPLATE_DEFAULTS } from "@repo/schemas/auto-switcher/constants";
import type { AutoSwitcherSettings } from "@repo/schemas/auto-switcher/settings";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";

/*
 * The walk the cloud OBS page simulates, and the rules it is judged by. Pure
 * on purpose: no React in here, so it can be read and tested without a
 * browser. switcher-demo-store wraps it in a provider.
 *
 * A small form of what the old TypeScript switcher does: each second is judged
 * alone. A bitrate under the lowest, or more lost packets than the most, is a
 * bad second. Bad seconds in a row for the frozen time (fallback_after_s) switch
 * scene, good seconds in a row for the back time (recover_after_s) switch back,
 * and one second of the other kind starts the count again. A stream that starts
 * or comes back is checked for startup_after_s first. A bitrate of 0 is no
 * picture at all: after what OBS still has to play plus the extra wait
 * (offline_grace_s) the connection-lost scene goes on.
 *
 * The settings come from @repo/schemas/auto-switcher/constants through the
 * place cards, so the page cannot show a number the product does not ship.
 */

export const TICK_MS = 1000;

/** Video OBS still has to play when nothing comes in any more. */
export const BUFFERED_S = 4;

export type MetricKey = "bitrate" | "drop";
export type SwitcherState = "startup" | "live" | "degraded" | "offline";
export type NoticeKind = "degraded" | "offline" | "recovered";

/** One second of what the phone sends. kbps 0 means no picture. */
export interface Sample {
  kbps: number;
  drop: number;
}

/*
 * Which stretch of the walk we are in. The engine's state decides when to move
 * on, so the walk fits whichever place is picked. Three kinds of bad stretch
 * take turns: a dip shorter than every place's frozen time (no switch), a weak
 * connection (switch and back), and no picture at all (connection lost and back).
 */
export type Phase = "cruise" | "dip" | "weak" | "blackout" | "clearing";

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
  /** This second's picture, null while there is none. */
  sample: Sample | null;
  /** The last second with a picture, for notices sent while it is gone. */
  lastSample: Sample | null;
  /** Bad and good seconds in a row. */
  bad: number;
  good: number;
  /** Seconds without a picture. */
  absent: number;
  /** The warning source: on after 2 bad seconds in a row, off after 5 good ones. */
  warning: boolean;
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
  if (phase === "blackout") return { kbps: 0, drop: 0 };
  // Under a bridge: under every place's lowest bitrate, but not for long.
  if (phase === "dip") return { kbps: Math.round(180 + wobble(t, 120)), drop: Number(wobble(t + 17, 0.4).toFixed(1)) };
  // In the crowd: it stays that low, and packets get lost on the way.
  if (phase === "weak") {
    return { kbps: Math.round(120 + wobble(t + 5, 180)), drop: Number((1 + wobble(t + 11, 2)).toFixed(1)) };
  }
  return { kbps: Math.round(4400 + wobble(t, 2400)), drop: Number(wobble(t + 11, 0.2).toFixed(1)) };
}

export function initialEngine(): Engine {
  return {
    t: 0,
    phase: "cruise",
    phaseT: 0,
    // A new stream is checked before it goes on the live scene.
    state: "startup",
    stateT: 0,
    sample: null,
    lastSample: null,
    bad: 0,
    good: 0,
    absent: 0,
    warning: false,
    owed: false,
    notices: [],
    nextNoticeId: 0,
    cycle: 0,
  };
}

/** Which signals make this second bad. A limit of 0 is off. */
export function badSignals(sample: Sample, s: AutoSwitcherSettings): Record<MetricKey, boolean> {
  return {
    bitrate: sample.kbps > 0 && sample.kbps < s.low_bitrate_kbps,
    drop: sample.kbps > 0 && s.max_drop_pct > 0 && sample.drop > s.max_drop_pct,
  };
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
  if (e.absent > 0 && e.state !== "offline") return p("offline", e.absent, BUFFERED_S + s.offline_grace_s);
  if (e.state === "live" && e.bad > 0) return p("fallback", e.bad, s.fallback_after_s);
  if (e.state === "startup") return p("recover", e.good, s.startup_after_s);
  if (e.state === "degraded") return p("recover", e.good, s.recover_after_s);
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
const PHASE_HOLD = { cruise: 8, dip: 2, weak: 3, blackout: 3, clearing: 3 } as const;
/** A backstop, not a schedule. */
const PHASE_CEILING = 90;
const BAD_STRETCHES: Phase[] = ["dip", "weak", "blackout"];

function nextPhase(phase: Phase, phaseT: number, state: SwitcherState, stateT: number, cycle: number): Phase {
  const stuck = phaseT >= PHASE_CEILING;
  if (phase === "cruise") return phaseT < PHASE_HOLD.cruise ? "cruise" : BAD_STRETCHES[cycle % 3]!;
  if (phase === "dip") return phaseT >= PHASE_HOLD.dip ? "clearing" : "dip";
  if (phase === "weak") return (state === "degraded" && stateT >= PHASE_HOLD.weak) || stuck ? "clearing" : "weak";
  if (phase === "blackout") {
    return (state === "offline" && stateT >= PHASE_HOLD.blackout) || stuck ? "clearing" : "blackout";
  }
  return (state === "live" && stateT >= PHASE_HOLD.clearing) || stuck ? "cruise" : "clearing";
}

export function step(prev: Engine, s: AutoSwitcherSettings, manual?: Sample | null): Engine {
  const t = prev.t + 1;
  const sample = manual ?? nextSample(prev.phase, t);
  let { bad, good, absent, state, warning } = prev;
  let notice: NoticeKind | null = null;

  if (sample.kbps <= 0) {
    // No picture is no bad second: a total outage gives one switch.
    absent += 1;
    if (state !== "offline" && absent >= BUFFERED_S + s.offline_grace_s) {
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
      bad = 0;
      good = 0;
    }
    const isBad = Object.values(badSignals(sample, s)).some(Boolean);
    bad = isBad ? bad + 1 : 0;
    good = isBad ? 0 : good + 1;

    if ((state === "live" && bad >= s.fallback_after_s) || (state === "startup" && bad >= s.startup_after_s)) {
      state = "degraded";
      warning = false;
      notice = "degraded";
    } else if (
      (state === "startup" && good >= s.startup_after_s) ||
      (state === "degraded" && good >= s.recover_after_s)
    ) {
      state = "live";
      notice = "recovered";
    } else if (state === "live") {
      if (!warning && bad >= WARNING_SHOW_S) warning = true;
      else if (warning && good >= WARNING_HIDE_S) warning = false;
    }
  }

  const stateT = state !== prev.state ? 0 : prev.stateT + 1;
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
    sample: picture,
    lastSample,
    bad,
    good,
    absent,
    warning,
    owed,
    notices,
    nextNoticeId,
  };
}
