"use client";

import { takeDownDiscordMessage } from "@/actions/discord/messages";
import type { MessageSummary } from "@/lib/discord/messages/view";
import { AskFirst, type QuestionProps } from "./ask-first";

/** On the button, and again on the one that does it. */
export const TAKE_DOWN = "Take out of Discord";
/** Also when it is deleted: the button to agree goes with it. */
export const ROLE_RIGHT_AWAY = " New members then get their role right away, because there is nothing to agree to any more.";

interface TakeDownMessageProps extends QuestionProps {
  guildId: string;
  message: Pick<MessageSummary, "id" | "name" | "times" | "givesRole">;
}

/** Asks before a message goes out of its channel, and says that it stays here. */
export function TakeDownMessage({ guildId, message: { id, name, times, givesRole }, ...question }: TakeDownMessageProps) {
  return (
    <AskFirst
      {...question}
      title={`Take ${name} out of Discord?`}
      confirm={TAKE_DOWN}
      busy="Taking it out…"
      action={() => takeDownDiscordMessage({ guildId, id })}
      done="It's out of Discord, and a draft here."
      lostAnswer="StreamWizard didn't answer. Look in Discord to see if it's gone before you try again."
    >
      The bot deletes it in the channel. It stays here as a draft, so you can change it and post it again.
      {givesRole && ROLE_RIGHT_AWAY}
      {times.some(({ enabled }) => enabled) && " It still goes out by itself at the times you set. Switch those off if you don't want that."}
      {times.some(({ lastRunAt }) => lastRunAt !== null) && " What it already sent by itself stays in the channel."}
    </AskFirst>
  );
}
