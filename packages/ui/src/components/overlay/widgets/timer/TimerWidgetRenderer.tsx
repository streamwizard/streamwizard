"use client";

import { useEffect, useState } from "react";
import { useGoogleFont } from "../../hooks/use-google-font";
import { FitText } from "../goal/presets/shared";
import { formatCountdownMs, formatElapsedMs } from "../../lib/format-countdown";
import { liveTimerMs, type LiveEntry } from "../../live/live-state";
import { useLiveEntry } from "../../live/live-timers";
import {
  normalizeTimerWidgetConfig,
  resolvedTextWidgetFontFamily,
  type TimerWidgetItemConfig,
} from "../../types/widgets";
import type { WidgetRenderProps } from "../text/TextWidgetRenderer";

function justifyForAlign(align: "left" | "center" | "right"): string {
  if (align === "left") return "flex-start";
  if (align === "right") return "flex-end";
  return "center";
}

/**
 * The instant the display is measured against: the deadline of a countdown, or
 * the start of a stopwatch. Null when a countdown's target date is unreadable.
 */
function anchorMsFromConfig(cfg: TimerWidgetItemConfig): number | null {
  if (cfg.countdownMode === "absolute") {
    const t = Date.parse(cfg.targetAtIso);
    return Number.isNaN(t) ? null : t;
  }
  if (cfg.countdownMode === "stopwatch") return Date.now();
  return Date.now() + cfg.durationSeconds * 1000;
}

function computeDisplay(cfg: TimerWidgetItemConfig, anchorMs: number | null): string {
  if (anchorMs === null) return cfg.finishedText;
  if (cfg.countdownMode === "stopwatch") return formatElapsedMs(Date.now() - anchorMs);
  const left = anchorMs - Date.now();
  if (left <= 0) return cfg.finishedText;
  return formatCountdownMs(left);
}

/** A timer a workflow controls: what it was last set to, or its full time before that. */
function computeControlledDisplay(cfg: TimerWidgetItemConfig, live: LiveEntry | null): string {
  const stopwatch = cfg.countdownMode === "stopwatch";
  const ms = (live && liveTimerMs(live, stopwatch, Date.now())) ?? (stopwatch ? 0 : cfg.durationSeconds * 1000);
  if (stopwatch) return formatElapsedMs(ms);
  return ms <= 0 ? cfg.finishedText : formatCountdownMs(ms);
}

export function TimerWidgetRenderer({ item }: WidgetRenderProps) {
  const cfg = normalizeTimerWidgetConfig(item.config);
  const fontFamily = resolvedTextWidgetFontFamily(cfg);
  useGoogleFont(fontFamily);

  // Empty until the browser ticks: the time left depends on Date.now(), which
  // differs between server and browser, and a first paint that differs fails hydration.
  const [display, setDisplay] = useState("");
  const live = useLiveEntry(item.id);

  useEffect(() => {
    const c = normalizeTimerWidgetConfig(item.config);
    const controlled = c.startedBy === "workflow" && c.countdownMode !== "absolute";
    const anchor = controlled ? null : anchorMsFromConfig(c);
    const tick = () => setDisplay(controlled ? computeControlledDisplay(c, live) : computeDisplay(c, anchor));

    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [item.config, live]);

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        overflow: "hidden",
        display: "flex",
        alignItems: "center",
        justifyContent: justifyForAlign(cfg.align),
        boxSizing: "border-box",
        padding: "4px 8px",
        color: cfg.color,
        fontSize: cfg.fontSize,
        fontWeight: cfg.fontWeight,
        fontFamily: `"${fontFamily}", sans-serif`,
        textAlign: cfg.align,
      }}
    >
      {/* Shrinks to fit, so a long finished text isn't cut at the edge. */}
      <FitText align={cfg.align} style={{ fontVariantNumeric: "tabular-nums", lineHeight: 1.375 }}>
        {display}
      </FitText>
    </div>
  );
}
