"use client";

import { Input, Slider, ToggleGroup, ToggleGroupItem } from "@repo/ui";
import { useMemo, useState } from "react";
import { bestUnit, type DurationUnit, describeSeconds, inUnit, nearestStop, sliderTicks, stopsWithin, toSeconds, UNITS } from "./duration-scale";

type DurationFieldProps = {
  id: string;
  value: unknown;
  min?: number;
  max: number;
  onChange(value: number | undefined): void;
};

/** A time in seconds: drag the slider for the usual times, or type any amount up to `max`. */
export function DurationField({ id, value, min = 1, max, onChange }: DurationFieldProps) {
  const seconds = typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const [unit, setUnit] = useState<DurationUnit>(() => (seconds ? bestUnit(seconds) : "s"));
  // What's in the box while typing, so "1." or an empty box isn't overwritten mid-edit.
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (seconds === undefined ? "" : String(inUnit(seconds, unit)));
  const stops = useMemo(() => stopsWithin(min, max), [min, max]);
  const ticks = useMemo(() => sliderTicks(stops), [stops]);
  const lastStop = stops[stops.length - 1] ?? max;

  const setFromSlider = (index: number) => {
    const next = stops[index] ?? min;
    setDraft(null);
    setUnit(bestUnit(next));
    onChange(next);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Input
          id={id}
          inputMode="decimal"
          className="w-24"
          value={shown}
          onChange={(e) => {
            setDraft(e.target.value);
            onChange(toSeconds(e.target.value, unit, min, max));
          }}
          onBlur={() => setDraft(null)}
        />
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={unit}
          onValueChange={(next) => {
            if (!next) return;
            const nextUnit = next as DurationUnit;
            setUnit(nextUnit);
            // Keep the number, change what it means: 5 sec becomes 5 min.
            if (seconds !== undefined) {
              setDraft(null);
              onChange(toSeconds(String(inUnit(seconds, unit)), nextUnit, min, max));
            }
          }}
          aria-label="Unit"
        >
          {UNITS.map((u) => (
            <ToggleGroupItem key={u.value} value={u.value} className="px-3">
              {u.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <div className="space-y-1.5">
        <Slider
          min={0}
          max={Math.max(stops.length - 1, 1)}
          step={1}
          value={[nearestStop(seconds ?? min, stops)]}
          onValueChange={([index]) => setFromSlider(index ?? 0)}
          aria-label="Time"
        />
        <div className="text-muted-foreground relative h-4 text-[11px]">
          {ticks.map((tick, i) => (
            <span
              key={tick}
              className="absolute whitespace-nowrap"
              style={{
                left: `${(nearestStop(tick, stops) / Math.max(stops.length - 1, 1)) * 100}%`,
                transform: i === 0 ? undefined : i === ticks.length - 1 ? "translateX(-100%)" : "translateX(-50%)",
              }}
            >
              {describeSeconds(tick)}
            </span>
          ))}
        </div>
      </div>

      <p className="text-muted-foreground text-xs">
        {seconds === undefined
          ? `Pick a time, or type any time from ${describeSeconds(min)} to ${describeSeconds(max)}.`
          : seconds > lastStop
            ? `${describeSeconds(seconds)}. Longer than the slider goes, that's fine up to ${describeSeconds(max)}.`
            : `${describeSeconds(seconds)}.`}
      </p>
    </div>
  );
}
