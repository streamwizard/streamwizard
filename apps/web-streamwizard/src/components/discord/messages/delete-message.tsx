"use client";

import { deleteDiscordMessage } from "@/actions/discord/messages";
import type { MessageSummary } from "@/lib/discord/messages/view";
import { AskFirst, type QuestionProps } from "./ask-first";

interface DeleteMessageProps extends QuestionProps {
  guildId: string;
  message: Pick<MessageSummary, "id" | "name" | "status" | "times">;
  onDeleted?(): void;
}

/** Asks before a message goes, and says what goes with it. */
export function DeleteMessage({ guildId, message: { id, name, status, times }, onDeleted, ...question }: DeleteMessageProps) {
  return (
    <AskFirst
      {...question}
      title={`Delete ${name}?`}
      confirm={status === "draft" ? "Delete" : "Delete and take out of Discord"}
      busy="Deleting…"
      action={() => deleteDiscordMessage({ guildId, id })}
      done="Message deleted."
      lostAnswer="StreamWizard didn't answer. Reload the page to see if it's gone before you try again."
      onDone={onDeleted}
    >
      {status === "draft" ? "It isn't in Discord, so nobody there notices." : "The bot also takes it out of Discord."}
      {times.length > 0 && " It stops going out by itself. What it sent that way stays in the channel."} This can&apos;t be undone.
      {status !== "draft" && " Want to use it again later? Only take it out of Discord."}
    </AskFirst>
  );
}
