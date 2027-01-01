"use client";

import { AtSign } from "lucide-react";
import { Label, NativeSelect, NativeSelectOption, Switch } from "@repo/ui";
import { validateBirthday, DEFAULT_BIRTHDAY } from "@repo/discord-message/birthday";
import { Picker } from "@repo/ui/components/discord/pickers";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { saveDiscordBirthdays, testDiscordBirthday } from "@/actions/discord/birthdays";
import { DesignBuilder } from "@/components/discord/messages/design-builder";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { SendTest } from "@/components/discord/parts/send-test";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { timeZoneOptions } from "@/components/workflows/builder/settings/schedule-value";
import { BIRTHDAY_MAX_ELEMENTS, BIRTHDAY_PRESETS, birthdayVariables, hourLabel, namesTheBirthday } from "@/lib/discord/birthdays/message";
import { serverIconChoice } from "@/lib/discord/server-icon";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import { discordBirthdaysSchema, type DiscordBirthdaysForm } from "@/schemas/discord/birthdays";
import { BirthdayRole } from "./birthday-role";

/** The one button that does something is the one that asks for a birthday. */
const BUTTONS = { actions: [], birthdays: true };
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

interface BirthdaysFormProps {
  guildId: string;
  serverName: string;
  /** The address of the server's icon. */
  serverIcon: string | null;
  saved: DiscordBirthdaysForm;
  isOn: boolean;
  /** No channel was ever picked, so saving one also switches it on. */
  switchesOn: boolean;
  /** Whether they can put their own pictures on a banner. */
  uploads: boolean;
}

/** What the bot posts on a birthday, where and when, and what goes with it. */
export function BirthdaysForm({ guildId, serverName, serverIcon, saved, isOn, switchesOn, uploads }: BirthdaysFormProps) {
  const input = ({ timeZone, ...draft }: DiscordBirthdaysForm) => ({ guildId, ...draft, timeZone: timeZone ?? browserTimeZone() });
  const form = useSettingsForm<DiscordBirthdaysForm>({
    saved,
    check: (draft) => discordBirthdaysSchema.safeParse(input(draft)).error?.issues[0]?.message ?? validateBirthday(draft.message, serverName)[0]?.message ?? null,
    save: (draft) => saveDiscordBirthdays(input(draft)),
    done: ({ channelId }) => {
      if (!channelId) return "Saved. Nothing happens yet: pick a channel when you're ready.";
      return isOn || switchesOn ? "Saved." : "Saved. Nothing happens yet: switch birthdays on when you're ready.";
    },
  });
  const { draft, change, pending } = form;

  return (
    <SettingsFormFrame
      form={form}
      saveLabel={switchesOn && draft.channelId ? "Save and switch on" : undefined}
      actions={
        <SendTest test={() => testDiscordBirthday({ guildId })} channelId={draft.channelId} canTest={saved.channelId !== null} switchesOn={switchesOn} form={form} />
      }
    >
      <div className="-mx-4 border-b px-4 pb-4 sm:flex sm:items-start sm:gap-4">
        <Label htmlFor="birthday-channel" className="mb-2 shrink-0 sm:mb-0 sm:h-9">
          Post it in
        </Label>
        <ChannelPicker
          id="birthday-channel"
          value={draft.channelId}
          disabled={pending}
          inline
          create={{ guildId, name: "birthdays", forEverybody: true, feature: "birthdays" }}
          onChange={(channelId) => change({ channelId, timeZone: draft.timeZone ?? browserTimeZone() })}
        />
      </div>
      <DesignBuilder
        uploads={uploads}
        value={draft.message}
        onChange={(message) => change({ message })}
        onReset={() => change({ message: DEFAULT_BIRTHDAY })}
        presets={BIRTHDAY_PRESETS}
        variables={birthdayVariables(serverName)}
        pictures={[serverIconChoice(serverIcon)]}
        buttonChoices={BUTTONS}
        cause="It's somebody's birthday"
        maxElements={BIRTHDAY_MAX_ELEMENTS}
        disabled={pending}
        notes={<PingNote ping={draft.ping} inText={namesTheBirthday(draft.message, true)} />}
      />
      <div>
        <SettingRow htmlFor="birthday-hour" label="Time" hint="Somebody who fills in their birthday on the day itself gets a message a bit later.">
          <NativeSelect id="birthday-hour" className="h-11 md:h-9" disabled={pending} value={draft.hour} onChange={({ target }) => change({ hour: Number(target.value) })}>
            {HOURS.map((hour) => (
              <NativeSelectOption key={hour} value={hour}>
                {hourLabel(hour)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingRow>
        {draft.timeZone !== null && (
          <SettingRow htmlFor="birthday-zone" label="Time zone" hint="Whose clock the time is on.">
            <Picker
              id="birthday-zone"
              options={timeZoneOptions(draft.timeZone)}
              value={draft.timeZone}
              onChange={(timeZone) => timeZone && change({ timeZone })}
              placeholder="Pick a time zone"
              emptyText="No time zone by that name."
              disabled={pending}
            />
          </SettingRow>
        )}
        <SettingRow htmlFor="birthday-ping" label="Ping them" hint="Whoever has their birthday gets a notification.">
          <Switch id="birthday-ping" checked={draft.ping} disabled={pending} onCheckedChange={(ping) => change({ ping })} />
        </SettingRow>
        <SettingRow htmlFor="birthday-role" label="Role for the day" hint="They get it with the message. It comes off after 24 hours.">
          <BirthdayRole id="birthday-role" guildId={guildId} value={draft.roleId} onChange={(roleId) => change({ roleId })} disabled={pending} />
        </SettingRow>
        <SettingRow htmlFor="birthday-list" label="Show the next birthdays" hint="Everybody can ask for them with /birthday next. It has who filled in their birthday after you switched this on.">
          <Switch id="birthday-list" checked={draft.list} disabled={pending} onCheckedChange={(list) => change({ list })} />
        </SettingRow>
        <SettingRow htmlFor="birthday-years" label="Server birthdays" hint="Also says who joined your server exactly 1, 2 or more years ago. It pings nobody.">
          <Switch id="birthday-years" checked={draft.serverYears} disabled={pending} onCheckedChange={(serverYears) => change({ serverYears })} />
        </SettingRow>
      </div>
    </SettingsFormFrame>
  );
}

/** What the builder can't show: whether anybody gets a notification. */
function PingNote({ ping, inText }: { ping: boolean; inText: boolean }) {
  const text = !ping
    ? "Nobody gets a ping, because that's off below."
    : inText
      ? "They get a ping. Discord doesn't notify anybody for a name inside a card, so the bot also puts it above."
      : "Nobody gets a ping: that only happens when {birthdays} is in the text, not in a title or on a banner.";
  return (
    <div className="text-muted-foreground flex items-start gap-2.5 text-sm">
      <AtSign aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1" data-record="true">
        {text}
      </p>
    </div>
  );
}
