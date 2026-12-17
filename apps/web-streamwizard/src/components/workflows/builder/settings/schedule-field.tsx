"use client";

import { Input, Label, ToggleGroup, ToggleGroupItem } from "@repo/ui";
import { describeSchedule, type Schedule, WEEKDAYS } from "@repo/workflows/schedule/schedule";
import { useEffect, useMemo } from "react";
import { OptionPicker } from "./option-picker";

type ScheduleFieldProps = {
  id: string;
  value: unknown;
  onChange(value: Schedule): void;
};

/** Monday first, the way most streamers read a week. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

function readSchedule(value: unknown): Schedule {
  const raw = (value ?? {}) as Partial<Schedule>;
  return {
    days: Array.isArray(raw.days) ? raw.days.filter((d) => Number.isInteger(d)) : [],
    time: typeof raw.time === "string" ? raw.time : "20:00",
    timeZone: typeof raw.timeZone === "string" ? raw.timeZone : "UTC",
  };
}

function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** "On a schedule": which days, what time, and in which timezone. */
export function ScheduleField({ id, value, onChange }: ScheduleFieldProps) {
  const schedule = readSchedule(value);
  const zones = useMemo(() => Intl.supportedValuesOf("timeZone").map((zone) => ({ value: zone, label: zone.replaceAll("_", " ") })), []);

  // A new schedule starts in UTC (the catalog can't know the streamer's zone): switch it to theirs once.
  const unset = schedule.timeZone === "UTC";
  useEffect(() => {
    if (unset && browserTimeZone() !== "UTC") onChange({ ...schedule, timeZone: browserTimeZone() });
    // Only when the field first shows a UTC schedule.
    // biome-ignore lint/correctness/useExhaustiveDependencies: see above.
  }, [unset]);

  return (
    <div className="space-y-3">
      <ToggleGroup
        id={id}
        type="multiple"
        variant="outline"
        size="sm"
        className="flex-wrap"
        value={schedule.days.map(String)}
        onValueChange={(days) => onChange({ ...schedule, days: days.map(Number) })}
        aria-label="Days"
      >
        {WEEK_ORDER.map((day) => (
          <ToggleGroupItem key={day} value={String(day)} className="px-2.5" aria-label={WEEKDAYS[day]}>
            {WEEKDAYS[day].slice(0, 3)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="grid grid-cols-[auto_1fr] items-center gap-2">
        <Label htmlFor={`${id}-time`} className="text-xs">
          Time
        </Label>
        <Input id={`${id}-time`} type="time" className="w-32" value={schedule.time} onChange={(e) => onChange({ ...schedule, time: e.target.value })} />
        <Label htmlFor={`${id}-zone`} className="text-xs">
          Timezone
        </Label>
        <OptionPicker id={`${id}-zone`} value={schedule.timeZone} options={zones} onChange={(timeZone) => onChange({ ...schedule, timeZone })} />
      </div>
      <p className="text-muted-foreground text-xs">
        {schedule.days.length > 0 ? `${describeSchedule(schedule)}, ${schedule.timeZone.replaceAll("_", " ")} time.` : "Pick at least one day."}
      </p>
    </div>
  );
}
