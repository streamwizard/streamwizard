"use client";

import { Slider } from "@repo/ui";
import type { MetricKey } from "@/components/public/cloud-obs/switcher/switcher-demo-store";

/*
 * One signal slider inside the phone node. In walk mode the thumb follows the
 * walk, snapping once a second like the numbers do; grabbing it hands the
 * sample to the visitor. The tick marks the picked place's limit.
 */

const SLIDER_CONFIG: Record<MetricKey, { min: number; max: number; step: number; ariaLabel: string }> = {
  // Ranges cover every place's limits and the walk's own numbers. Bitrate
  // reaches 0: no picture at all.
  fps: { min: 0, max: 60, step: 1, ariaLabel: "Frame rate in frames per second" },
  bitrate: { min: 0, max: 8000, step: 50, ariaLabel: "Bitrate in kilobits per second" },
  drop: { min: 0, max: 10, step: 0.1, ariaLabel: "Lost packets in percent" },
};

interface SignalSliderProps {
  metricKey: MetricKey;
  value: number;
  /** The place's limit, or null when this signal is not judged. */
  threshold: number | null;
  mode: "walk" | "manual";
  onGrab: () => void;
  onChange: (value: number) => void;
}

export function SignalSlider({ metricKey, value, threshold, mode, onGrab, onChange }: SignalSliderProps) {
  const cfg = SLIDER_CONFIG[metricKey];
  const clamped = Math.min(cfg.max, Math.max(cfg.min, value));
  const tick = threshold === null ? null : ((threshold - cfg.min) / (cfg.max - cfg.min)) * 100;

  return (
    <div className="relative">
      <Slider
        value={[clamped]}
        min={cfg.min}
        max={cfg.max}
        step={cfg.step}
        aria-label={cfg.ariaLabel}
        onPointerDown={onGrab}
        onValueChange={([next]) => onChange(next ?? cfg.min)}
        className={`[&_[data-slot=slider-track]]:h-1 [&_[data-slot=slider-track]]:bg-white/[0.07] [&_[data-slot=slider-range]]:bg-purple-400/50 [&_[data-slot=slider-thumb]]:size-3 [&_[data-slot=slider-thumb]]:border-purple-300/60 ${
          mode === "walk" ? "cursor-grab [&_[data-slot=slider-thumb]]:opacity-70" : ""
        }`}
      />
      {/* Limit marker; the number itself is printed in the switcher node. */}
      {tick === null ? null : (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-purple-300/80"
          style={{ left: `${tick}%` }}
        />
      )}
    </div>
  );
}
