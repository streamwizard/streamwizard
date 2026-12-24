"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button, Card, Collapsible, CollapsibleContent, CollapsibleTrigger, Input, NativeSelect, NativeSelectOption, Switch } from "@repo/ui";
import { Picker } from "@repo/ui/components/discord/pickers";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { WEEKDAYS } from "@repo/workflows/schedule/schedule";
import { saveDiscordMessageSchedule } from "@/actions/discord/message-schedules";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { UnsavedChangesDialog } from "@/components/shared/unsaved-changes-dialog";
import { timeZoneOptions } from "@/components/workflows/builder/settings/schedule-value";
import type { Refusal } from "@/lib/discord/messages/refusal";
import { isHourly, isWeekly, type MessageTiming, REPEATS, timesOfDay } from "@/lib/discord/messages/timing";
import { RefusalNote } from "./refusal-note";

export interface TimeDraft {
  timing: MessageTiming;
  channelId: string | null;
  deletePrevious: boolean;
}

interface TimeFormProps {
  guildId: string;
  messageId: string;
  /** Null for a new one. */
  id: string | null;
  saved: TimeDraft;
  /** Off, it stays off when it's saved. */
  isOn: boolean;
  /** Closes the form, saved or not. */
  onDone(): void;
}

const ONCE = "once";
/** Monday first, as on a calendar. */
const DAYS = [1, 2, 3, 4, 5, 6, 0];

/** How often a message goes out by itself, and when. */
export function TimeForm({ guildId, messageId, id, saved, isOn, onDone }: TimeFormProps) {
  const [refused, setRefused] = useState<Refusal | null>(null);
  // Open when a channel still has to be picked: without one it can't be saved.
  const [showsMore, setShowsMore] = useState(saved.channelId === null);

  const form = useSettingsForm<TimeDraft>({
    saved,
    check: ({ channelId }) => (channelId ? null : "Pick a channel first."),
    save: async ({ timing, channelId, deletePrevious }) => {
      const answer = await saveDiscordMessageSchedule({ guildId, id, messageId, channelId: channelId ?? "", timing, deletePrevious });
      if (!answer.success) return answer;
      setRefused(answer.refused);
      if (answer.refused?.field === "channel") setShowsMore(true);
      return answer.refused ? { success: false, error: answer.refused.text } : answer;
    },
    done: isOn ? "Saved. The bot sends it from now on." : "Saved. It's still off: switch it on to let the bot send it.",
    onSaved: onDone,
  });
  const { draft, change, pending } = form;
  const { timing } = draft;
  const repeats = timing.everyMinutes !== null;
  const times = timesOfDay(timing);
  const changeTiming = (patch: Partial<MessageTiming>) => {
    setRefused(null);
    change({ timing: { ...timing, ...patch } });
  };

  const field = (name: string) => `time-${id ?? "new"}-${name}`;
  const size = "h-11 md:h-9";

  return (
    <Card className="gap-4 p-4">
      <div className="divide-y">
        <SettingRow htmlFor={field("repeat")} label="How often">
          <NativeSelect
            id={field("repeat")}
            className={size}
            disabled={pending}
            value={timing.everyMinutes ?? ONCE}
            onChange={({ target }) => changeTiming({ everyMinutes: target.value === ONCE ? null : Number(target.value) })}
          >
            {REPEATS.map(({ everyMinutes, label }) => (
              <NativeSelectOption key={label} value={everyMinutes ?? ONCE}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingRow>
        {isWeekly(timing) && (
          <SettingRow htmlFor={field("day")} label="Day">
            <NativeSelect
              id={field("day")}
              className={size}
              disabled={pending}
              value={timing.weekday}
              onChange={({ target }) => changeTiming({ weekday: Number(target.value) })}
            >
              {DAYS.map((day) => (
                <NativeSelectOption key={day} value={day}>
                  {WEEKDAYS[day]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </SettingRow>
        )}
        {!repeats && (
          <SettingRow htmlFor={field("date")} label="Date">
            <Input
              id={field("date")}
              type="date"
              className={`${size} w-44`}
              disabled={pending}
              value={timing.date}
              onChange={({ target }) => changeTiming({ date: target.value })}
            />
          </SettingRow>
        )}
        <SettingRow htmlFor={field("time")} label="Time" hint={isHourly(timing) ? (times ? `It goes out at ${times}.` : "Only the minutes count: it goes out every hour.") : undefined}>
          <Input
            id={field("time")}
            type="time"
            className={`${size} w-36`}
            disabled={pending}
            value={timing.time}
            onChange={({ target }) => changeTiming({ time: target.value })}
          />
        </SettingRow>
        {repeats && (
          <SettingRow htmlFor={field("previous")} label="Delete the last one" hint="Only the newest one stays in the channel.">
            <Switch id={field("previous")} disabled={pending} checked={draft.deletePrevious} onCheckedChange={(deletePrevious) => change({ deletePrevious })} />
          </SettingRow>
        )}
      </div>
      <RefusalNote refused={refused} field="timing" />

      <Collapsible open={showsMore} onOpenChange={setShowsMore}>
        <CollapsibleTrigger className="group text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex min-h-11 items-center gap-1 rounded text-sm outline-none focus-visible:ring-[3px] md:min-h-8">
          <ChevronDown aria-hidden className="h-4 w-4 transition-transform group-data-[state=closed]:-rotate-90 motion-reduce:transition-none" /> More options
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3 divide-y">
          <SettingRow htmlFor={field("channel")} label="Channel" hint="It can go somewhere else than the message you post yourself.">
            <div className="w-full min-w-0 space-y-1.5">
              <ChannelPicker
                id={field("channel")}
                value={draft.channelId}
                disabled={pending}
                onChange={(channelId) => {
                  setRefused(null);
                  change({ channelId });
                }}
              />
              <RefusalNote refused={refused} field="channel" />
            </div>
          </SettingRow>
          <SettingRow htmlFor={field("zone")} label="Time zone" hint="Whose clock the time is on.">
            <Picker
              id={field("zone")}
              options={timeZoneOptions(timing.timeZone)}
              value={timing.timeZone}
              onChange={(timeZone) => timeZone && changeTiming({ timeZone })}
              placeholder="Pick a time zone"
              emptyText="No time zone by that name."
              disabled={pending}
            />
          </SettingRow>
        </CollapsibleContent>
      </Collapsible>

      <RefusalNote refused={refused} field="message" />
      <div className="flex justify-end gap-2 border-t pt-4">
        <Button size="sm" variant="ghost" className="h-11 md:h-8" disabled={pending} onClick={() => form.requestLeave(onDone)}>
          Cancel
        </Button>
        <Button size="sm" className="h-11 md:h-8" disabled={pending} onClick={form.save}>
          {pending ? "Saving…" : id ? "Save changes" : "Save and switch on"}
        </Button>
      </div>
      <UnsavedChangesDialog {...form.leaveDialog} />
    </Card>
  );
}
