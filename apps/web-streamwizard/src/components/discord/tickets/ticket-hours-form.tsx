"use client";

import { Switch } from "@repo/ui";
import { Picker } from "@repo/ui/components/discord/pickers";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { TICKET_MESSAGE_MAX } from "@repo/discord-message";
import { hasWorkingHours } from "@repo/supabase/queries/tickets/hours";
import { saveDiscordTicketHours } from "@/actions/discord/tickets-hours";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { timeZoneOptions } from "@/components/workflows/builder/settings/schedule-value";
import { FIRST_DAYS, NO_DAYS, toStoredHours } from "@/lib/discord/tickets/hours";
import { messageVariables } from "@/lib/discord/tickets/texts";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import { type TicketHoursForm as Hours, ticketHoursSchema } from "@/schemas/discord/tickets";
import type { SavedHours } from "@/server/discord/tickets/page-data";
import { BotText } from "./bot-text";
import { HoursFields } from "./hours-fields";

const NOTICE = messageVariables("workingHoursNotice");

/** When the team is there, and what people read when it isn't. */
export function TicketHoursForm({ guildId, saved }: { guildId: string; saved: SavedHours }) {
  const input = ({ timeZone, days, ...draft }: SavedHours): Hours & { guildId: string } => ({
    guildId,
    ...draft,
    timeZone: timeZone ?? "UTC",
    // What is half typed doesn't matter once it's off.
    days: draft.enabled ? days : NO_DAYS,
  });
  const form = useSettingsForm<SavedHours>({
    saved,
    save: (draft) => saveDiscordTicketHours(input(draft)),
    check: (draft) => ticketHoursSchema.safeParse(input(draft)).error?.issues[0]?.message ?? null,
    done: "Saved.",
  });
  const { draft, change, pending } = form;

  function toggle(enabled: boolean) {
    if (!enabled) return change({ enabled });
    const timeZone = draft.timeZone ?? browserTimeZone();
    const isNew = !hasWorkingHours(toStoredHours(timeZone, draft.days));
    change({ enabled, timeZone, days: isNew ? FIRST_DAYS : draft.days });
  }

  return (
    <SettingsFormFrame form={form}>
      <div>
        <SettingRow htmlFor="hours-on" label="Tell people when your team is away" hint="They can still open a ticket. Outside your hours the bot tells them when somebody is back.">
          <Switch id="hours-on" checked={draft.enabled} disabled={pending} onCheckedChange={toggle} />
        </SettingRow>
        {draft.enabled && (
          <SettingRow htmlFor="hours-zone" label="Time zone" hint="Whose clock the times are on.">
            <Picker
              id="hours-zone"
              options={timeZoneOptions(draft.timeZone ?? "UTC")}
              value={draft.timeZone}
              onChange={(timeZone) => timeZone && change({ timeZone })}
              placeholder="Pick a time zone"
              emptyText="No time zone by that name."
              disabled={pending}
            />
          </SettingRow>
        )}
      </div>
      {draft.enabled && (
        <div className="space-y-5">
          <HoursFields days={draft.days} disabled={pending} onChange={(days) => change({ days })} />
          <BotText
            id="hours-notice"
            label="What people read when your team is away"
            value={draft.notice}
            max={TICKET_MESSAGE_MAX}
            placeholder="Leave it empty for the bot's own text"
            variables={NOTICE}
            disabled={pending}
            onChange={(notice) => change({ notice })}
          />
        </div>
      )}
    </SettingsFormFrame>
  );
}
