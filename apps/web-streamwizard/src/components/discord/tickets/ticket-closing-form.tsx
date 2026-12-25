"use client";

import { Switch } from "@repo/ui";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import type { TicketMessageKey } from "@repo/discord-message";
import { saveDiscordTicketClosing } from "@/actions/discord/tickets-closing";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { MoreOptions } from "@/components/discord/rooms/more-options";
import { CLOSE_MODES, QUIET_CHOICES } from "@/lib/discord/tickets/limits";
import { exampleNote, messageVariables, TEXT_MAX } from "@/lib/discord/tickets/texts";
import { type TicketClosingForm as Closing, ticketClosingSchema } from "@/schemas/discord/tickets";
import { BotText } from "./bot-text";
import { ChoiceSelect } from "./fields";

const NEVER_OR = [{ value: null, label: "Never" }, ...QUIET_CHOICES];

type OwnText = keyof Closing["texts"] & TicketMessageKey;

/** Who closes a ticket, when one closes by itself, and what the bot says then. */
export function TicketClosingForm({ guildId, saved }: { guildId: string; saved: Closing }) {
  const form = useSettingsForm<Closing>({
    saved,
    save: (draft) => saveDiscordTicketClosing({ guildId, ...draft }),
    check: (draft) => ticketClosingSchema.safeParse({ guildId, ...draft }).error?.issues[0]?.message ?? null,
    done: "Saved.",
  });
  const { draft, change, pending } = form;
  const hours = {
    "request.hours": String(draft.questionHours),
    ...(draft.remindAfterHours && { "stale.hours": String(draft.remindAfterHours) }),
    ...(draft.closeAfterHours && { "close.hours": String(draft.closeAfterHours) }),
  };
  const text = (key: OwnText, label: string, hint?: string) => (
    <BotText
      id={`closing-${key}`}
      label={label}
      hint={hint}
      value={draft.texts[key]}
      max={TEXT_MAX[key]}
      placeholder="Leave it empty for the bot's own text"
      variables={messageVariables(key)}
      note={exampleNote(key, draft.texts[key])}
      chosen={hours}
      disabled={pending}
      onChange={(value) => change({ texts: { ...draft.texts, [key]: value } })}
    />
  );
  const reminds = draft.remindAfterHours !== null;
  const closesByItself = reminds && draft.closeAfterHours !== null;

  return (
    <SettingsFormFrame form={form}>
      <div>
        <SettingRow htmlFor="closing-who" label="Who can close a ticket">
          <ChoiceSelect id="closing-who" value={draft.closeMode} choices={CLOSE_MODES} disabled={pending} onChange={(closeMode) => change({ closeMode })} />
        </SettingRow>
        {draft.closeMode === "request" && (
          <SettingRow htmlFor="closing-question" label="Your team can answer that for" hint="After that the question is gone. The ticket stays open, and they can ask again.">
            <ChoiceSelect id="closing-question" value={draft.questionHours} choices={QUIET_CHOICES} disabled={pending} onChange={(questionHours) => change({ questionHours })} />
          </SettingRow>
        )}
        <SettingRow htmlFor="closing-quiet" label="Remind them when it's quiet" hint="The bot asks in the ticket if they still need help.">
          <ChoiceSelect id="closing-quiet" value={draft.remindAfterHours} choices={NEVER_OR} disabled={pending} onChange={(remindAfterHours) => change({ remindAfterHours })} />
        </SettingRow>
        {reminds && (
          <SettingRow htmlFor="closing-auto" label="Then close it" hint="How long after the reminder, when nobody answers. A ticket that got its reminder before you switched this on gets another one first.">
            <ChoiceSelect id="closing-auto" value={draft.closeAfterHours} choices={NEVER_OR} disabled={pending} onChange={(closeAfterHours) => change({ closeAfterHours })} />
          </SettingRow>
        )}
        <SettingRow htmlFor="closing-leave" label="Close it when they leave the server">
          <Switch id="closing-leave" checked={draft.closeWhenMemberLeaves} disabled={pending} onCheckedChange={(closeWhenMemberLeaves) => change({ closeWhenMemberLeaves })} />
        </SettingRow>
        <SettingRow htmlFor="closing-copy" label="Send them a copy" hint="When a ticket closes, the bot sends the conversation in a direct message. It also asks for a rating there.">
          <Switch id="closing-copy" checked={draft.sendCopy} disabled={pending} onCheckedChange={(sendCopy) => change({ sendCopy })} />
        </SettingRow>
      </div>
      {(draft.sendCopy || reminds || draft.closeMode === "request") && (
        <MoreOptions>
          {draft.closeMode === "request" && text("closeRequest", "When somebody asks to close it")}
          {reminds && (closesByItself ? text("closingSoon", "The reminder") : text("staleWarning", "The reminder"))}
          {closesByItself && text("autoClosed", "The reason when it closes by itself", "It stands in the ticket's history, and in the message with the copy.")}
          {draft.sendCopy && text("closeDm", "The message with the copy")}
          {draft.sendCopy && text("feedbackPrompt", "The question for a rating", "Only for subjects that ask for one.")}
        </MoreOptions>
      )}
    </SettingsFormFrame>
  );
}
