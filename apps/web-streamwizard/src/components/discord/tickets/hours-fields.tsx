"use client";

import { Plus, Trash2 } from "lucide-react";
import { Button, Checkbox, Input, Label } from "@repo/ui";
import { WORKING_DAYS, WORKING_RANGES_PER_DAY, type WorkingDay } from "@repo/supabase/queries/tickets/hours";
import { DAY_NAMES, FIRST_TIMES, sameEveryDay, type TeamDays, type TeamTime } from "@/lib/discord/tickets/hours";

/** Wide enough for "10:00 PM". On a phone the clock goes: a tap opens the picker anyway. */
const TIME_FIELD = "h-11 w-24 px-2 max-sm:[&::-webkit-calendar-picker-indicator]:hidden sm:w-32 sm:px-3 md:h-9";

interface HoursFieldsProps {
  days: TeamDays;
  onChange(days: TeamDays): void;
  disabled: boolean;
}

/** The times of each day of the week. */
export function HoursFields({ days, onChange, disabled }: HoursFieldsProps) {
  const first = WORKING_DAYS.find((day) => days[day].length > 0);
  const set = (day: WorkingDay, times: TeamTime[]) => onChange({ ...days, [day]: times });

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="text-sm font-medium">When your team is there</legend>
      <div className="divide-y rounded-lg border">
        {WORKING_DAYS.map((day) => (
          <DayTimes key={day} name={DAY_NAMES[day]} times={days[day]} usual={first ? days[first] : [FIRST_TIMES]} onChange={(times) => set(day, times)} />
        ))}
      </div>
      {first && !sameEveryDay(days) && (
        <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" onClick={() => onChange(everyDayLike(days[first]))}>
          Use the times of {DAY_NAMES[first]} for every day
        </Button>
      )}
    </fieldset>
  );
}

const everyDayLike = (times: TeamTime[]): TeamDays => ({ mon: times, tue: times, wed: times, thu: times, fri: times, sat: times, sun: times });

interface DayTimesProps {
  name: string;
  times: readonly TeamTime[];
  /** What the day gets when it's switched on. */
  usual: TeamTime[];
  onChange(times: TeamTime[]): void;
}

function DayTimes({ name, times, usual, onChange }: DayTimesProps) {
  const change = (index: number, patch: Partial<TeamTime>) => onChange(times.map((time, at) => (at === index ? { ...time, ...patch } : time)));
  return (
    <div className="flex flex-col gap-x-4 px-3 py-2 sm:flex-row sm:items-start">
      <Label className="flex min-h-11 w-32 shrink-0 items-center gap-3 font-normal md:min-h-9">
        <Checkbox checked={times.length > 0} onCheckedChange={(on) => onChange(on === true ? usual : [])} />
        {name}
      </Label>
      {times.length === 0 ? (
        <p className="text-muted-foreground flex min-h-9 items-center text-sm">Away all day</p>
      ) : (
        <div className="min-w-0 space-y-2">
          {times.map((time, index) => {
            const which = times.length > 1 ? `${name}, time ${index + 1}` : name;
            return (
              <div key={index} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Input type="time" className={TIME_FIELD} aria-label={`${which}, from`} value={time.start} onChange={(event) => change(index, { start: event.target.value })} />
                <span className="text-muted-foreground text-sm">to</span>
                <Input type="time" className={TIME_FIELD} aria-label={`${which}, until`} value={time.end} onChange={(event) => change(index, { end: event.target.value })} />
                {times.length > 1 && (
                  <Button type="button" variant="ghost" size="icon" className="size-11 md:size-8" aria-label={`Remove time ${index + 1} of ${name}`} onClick={() => onChange(times.filter((_, at) => at !== index))}>
                    <Trash2 aria-hidden />
                  </Button>
                )}
                {time.end !== "" && time.end < time.start && time.end !== "00:00" && <span className="text-muted-foreground text-xs">the next day</span>}
              </div>
            );
          })}
          {times.length < WORKING_RANGES_PER_DAY && (
            <Button type="button" variant="ghost" size="sm" className="text-muted-foreground h-11 md:h-8" aria-label={`Add another time on ${name}`} onClick={() => onChange([...times, { start: "", end: "" }])}>
              <Plus aria-hidden />
              Add a time
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
