"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AUTO_SWITCHER_DEFAULT_PRESET } from "@repo/schemas/auto-switcher/constants";
import { currentSettings, placeOf, type AutoSwitcherSettings } from "@repo/schemas/auto-switcher/settings";
import type { PresetValue } from "@repo/obs-web/auto-switcher-place";
import type { StatusTextInput } from "@repo/obs-web/auto-switcher-status-text";
import { useDemoTracking } from "@/components/public/analytics/use-demo-tracking";
import {
  DEMO_DELAY_S,
  SCENE_NAMES,
  TICK_MS,
  badSignals,
  initialEngine,
  progressOf,
  step,
  type Engine,
  type MetricKey,
  type Notice,
  type NoticeKind,
  type Phase,
  type Sample,
  type SwitcherState,
} from "@/components/public/cloud-obs/switcher/switcher-engine";

export type { MetricKey, Notice, NoticeKind, Phase, Sample, SwitcherState };

/*
 * One simulated walk, shared by the sections of the cloud OBS page: the flow
 * diagram watches it, the place table and the deck mock retune it, and the
 * chat notices show the messages it produced. One provider, so a number is
 * the same number everywhere on the page. The rules are in switcher-engine.
 *
 * Grabbing a signal slider takes the walk over: the engine keeps judging once
 * a second, but the sample comes from the visitor until "Walk it again".
 */

/** Where the sliders land before anyone touches them. */
const SIGNAL_DEFAULTS: Sample = { fps: 30, kbps: 4500, drop: 0.1 };
const NO_PICTURE: Sample = { fps: 0, kbps: 0, drop: 0 };

/** One signal as the page shows it. `limit` null: not judged. */
export interface MetricReading {
  key: MetricKey;
  label: string;
  unit: string;
  value: number | null;
  limit: number | null;
  /** How the limit reads: "lowest" or "most". */
  rule: string;
  bad: boolean;
}

interface SwitcherDemo {
  /** The place cards' value: a place, or own values. */
  place: PresetValue;
  setPlace: (next: PresetValue) => void;
  settings: AutoSwitcherSettings;
  state: SwitcherState;
  /** What the product's status words read. */
  status: StatusTextInput;
  scene: string;
  metrics: MetricReading[];
  warning: boolean;
  /** Seconds without a picture. */
  absent: number;
  /** Seconds without a picture before the connection-lost scene. */
  offlineAfter: number;
  notices: Notice[];
  elapsed: number;
  running: boolean;
  restart: () => void;
  /** Elements that keep the walk ticking while they are on screen. */
  setVisible: (node: Element, visible: boolean) => void;
  mode: "walk" | "manual";
  phase: Phase;
  /** What the sliders show: instant while dragging, the walk's numbers otherwise. */
  signal: Sample;
  grabSignal: () => void;
  setSignal: (key: MetricKey, value: number) => void;
}

const SwitcherDemoContext = createContext<SwitcherDemo | null>(null);

export function useSwitcherDemo(): SwitcherDemo {
  const value = useContext(SwitcherDemoContext);
  if (!value) throw new Error("useSwitcherDemo must be used inside <SwitcherDemoProvider>");
  return value;
}

/**
 * Keeps the walk running while the element is on screen, so scrolling from
 * the diagram down to the chat feed does not pause it mid-outage.
 */
export function useSwitcherViewport<T extends HTMLElement>() {
  const { setVisible } = useSwitcherDemo();
  const ref = useRef<T>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setVisible(entry.target, entry.isIntersecting);
      },
      { threshold: 0 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      setVisible(node, false);
    };
  }, [setVisible]);

  return ref;
}

const SIGNAL_FIELD: Record<MetricKey, keyof Sample> = { fps: "fps", bitrate: "kbps", drop: "drop" };

export function SwitcherDemoProvider({ children }: { children: ReactNode }) {
  const [place, setPlaceState] = useState<PresetValue>({ preset: AUTO_SWITCHER_DEFAULT_PRESET, custom_settings: null });
  const [engine, setEngine] = useState<Engine>(initialEngine);
  const [running, setRunning] = useState(false);
  const [manual, setManual] = useState<Sample | null>(null);

  const settings = useMemo(() => currentSettings(place.preset, place.custom_settings), [place]);

  const track = useDemoTracking("auto_switcher");
  const visibleRef = useRef(new Set<Element>());
  // Refs, so a 60 fps drag or a stepper tap cannot reset the 1 s interval.
  const manualRef = useRef<Sample | null>(null);
  const settingsRef = useRef(settings);
  const engineRef = useRef(engine);
  const placeRef = useRef(place);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    engineRef.current = engine;
  }, [engine]);

  const setVisible = useCallback((node: Element, visible: boolean) => {
    const seen = visibleRef.current;
    if (visible) seen.add(node);
    else seen.delete(node);
    setRunning(seen.size > 0);
  }, []);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setEngine((prev) => step(prev, settingsRef.current, manualRef.current)), TICK_MS);
    return () => clearInterval(id);
  }, [running]);

  // "Walk it again" is also the way back from the sliders to the walk.
  const restart = useCallback(() => {
    track("replay");
    manualRef.current = null;
    setManual(null);
    setEngine(initialEngine());
  }, [track]);

  // A new place restarts the walk, so the same stretch plays out with the new
  // numbers. A new frozen time does not: tuning while it runs is the point.
  const setPlace = useCallback(
    (next: PresetValue) => {
      const previous = placeRef.current;
      const before = placeOf(previous.preset, previous.custom_settings);
      const after = placeOf(next.preset, next.custom_settings);
      placeRef.current = next;
      setPlaceState(next);
      const frozen = (v: PresetValue) => currentSettings(v.preset, v.custom_settings).fallback_after_s;
      if (before !== after) {
        track(`place_${after ?? "own"}`);
        if (!manualRef.current) setEngine(initialEngine());
      } else if (frozen(next) !== frozen(previous)) {
        track("frozen_time");
      }
    },
    [track],
  );

  const grabSignal = useCallback(() => {
    track("manual_signal");
    if (manualRef.current) return;
    // Take over from wherever the walk was, so nothing jumps.
    const seed = engineRef.current.sample ?? engineRef.current.lastSample ?? SIGNAL_DEFAULTS;
    manualRef.current = { ...seed };
    setManual(manualRef.current);
  }, [track]);

  const setSignal = useCallback(
    (key: MetricKey, value: number) => {
      const base = manualRef.current ?? engineRef.current.sample ?? SIGNAL_DEFAULTS;
      // One decimal for lost packets, whole numbers elsewhere.
      const rounded = key === "drop" ? Number(value.toFixed(1)) : Math.round(value);
      manualRef.current = { ...base, [SIGNAL_FIELD[key]]: rounded };
      setManual(manualRef.current);
    },
    [],
  );

  const metrics = useMemo<MetricReading[]>(() => {
    const sample = engine.sample;
    const bad = sample ? badSignals(sample, settings) : { fps: false, bitrate: false, drop: false };
    const limit = (v: number) => (v > 0 ? v : null);
    return [
      { key: "fps", label: "Frame rate", unit: "fps", value: sample?.fps ?? null, limit: limit(settings.min_fps), rule: "lowest", bad: bad.fps },
      { key: "bitrate", label: "Bitrate", unit: "kbps", value: sample?.kbps ?? null, limit: null, rule: "", bad: false },
      { key: "drop", label: "Lost packets", unit: "%", value: sample?.drop ?? null, limit: limit(settings.max_drop_pct), rule: "most", bad: bad.drop },
    ];
  }, [engine, settings]);

  const value = useMemo<SwitcherDemo>(
    () => ({
      place,
      setPlace,
      settings,
      state: engine.state,
      status: { state: engine.state, mode: "auto", progress: progressOf(engine, settings) },
      scene: engine.state === "live" ? SCENE_NAMES.live : SCENE_NAMES.offline,
      metrics,
      warning: engine.warning,
      absent: engine.absent,
      offlineAfter: DEMO_DELAY_S + settings.offline_grace_s,
      notices: engine.notices,
      elapsed: engine.t,
      running,
      restart,
      setVisible,
      mode: manual ? ("manual" as const) : ("walk" as const),
      phase: engine.phase,
      signal: manual ?? engine.sample ?? (engine.lastSample ? NO_PICTURE : SIGNAL_DEFAULTS),
      grabSignal,
      setSignal,
    }),
    [place, setPlace, settings, engine, metrics, running, restart, setVisible, manual, grabSignal, setSignal],
  );

  return <SwitcherDemoContext.Provider value={value}>{children}</SwitcherDemoContext.Provider>;
}
