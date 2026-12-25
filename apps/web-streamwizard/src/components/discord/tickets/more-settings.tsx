"use client";

import { EditableRow } from "@/components/discord/rooms/editable-row";
import { daysInWords } from "@/lib/discord/tickets/hours";
import { type CloseMode, QUIET_CHOICES } from "@/lib/discord/tickets/limits";
import type { TicketClosingForm as Closing } from "@/schemas/discord/tickets";
import type { SavedHours } from "@/server/discord/tickets/page-data";
import { TicketClosingForm } from "./ticket-closing-form";
import { TicketHoursForm } from "./ticket-hours-form";

const WHO_CLOSES: Record<CloseMode, string> = {
  staff_only: "Your team closes them.",
  request: "Your team closes them, and members can ask for it.",
  either: "Your team or the member closes them.",
};

const inWords = (hours: number) => QUIET_CHOICES.find(({ value }) => value === hours)?.label ?? `${hours} hours`;

function whenQuiet({ remindAfterHours, closeAfterHours }: Closing): string {
  if (remindAfterHours === null) return "Quiet ones stay open.";
  const reminder = `Quiet ones get a reminder after ${inWords(remindAfterHours)}`;
  return closeAfterHours === null ? `${reminder}.` : `${reminder} and close ${inWords(closeAfterHours)} later.`;
}

const whenThere = ({ enabled, days }: SavedHours): string =>
  enabled ? `Your team is there ${daysInWords(days)}. Outside those hours the bot says when somebody is back.` : "The bot doesn't say when your team is away.";

/** The settings that are fine as they are, each with what it does now. */
export function MoreSettings({ guildId, closing, hours }: { guildId: string; closing: Closing; hours: SavedHours }) {
  return (
    <>
      <EditableRow title="How tickets close" detail={`${WHO_CLOSES[closing.closeMode]} ${whenQuiet(closing)}`}>
        <TicketClosingForm guildId={guildId} saved={closing} />
      </EditableRow>
      <EditableRow title="When your team is there" detail={whenThere(hours)}>
        <TicketHoursForm guildId={guildId} saved={hours} />
      </EditableRow>
    </>
  );
}
