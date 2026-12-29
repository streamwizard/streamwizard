"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { BuiltMessage } from "@repo/discord-message";
import { postDiscordMessage } from "@/actions/discord/messages";
import { type SettingsForm, useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { messageIssues, type MessageStatus } from "@/lib/discord/messages/design";
import type { Refusal } from "@/lib/discord/messages/refusal";

/** What happened, by what Discord had before. */
const DONE: Record<MessageStatus, string> = {
  draft: "Posted. Go have a look in Discord.",
  partly: "Posted the rest. All of it is in Discord now.",
  posted: "Updated in Discord.",
  changed: "Updated in Discord.",
};

/** After saving alone. */
const SAVED: Record<MessageStatus, string> = {
  draft: "Saved.",
  partly: "Saved. The rest isn't in Discord yet.",
  posted: "Saved. Discord still shows the old one.",
  changed: "Saved. Discord still shows the old one.",
};

interface PostedDraft {
  channelId: string | null;
  message: BuiltMessage;
}

/** `id`: of a message that was made by this save. */
type SaveAnswer = { success: true; refused: Refusal } | { success: true; refused: null; id?: string } | { success: false; error: string };

interface MessageFormOptions<Draft> {
  guildId: string;
  /** Null: it is made by the first save. */
  id: string | null;
  status: MessageStatus;
  saved: Draft;
  save(draft: Draft): Promise<SaveAnswer>;
}

export interface MessageForm<Draft> extends SettingsForm<Draft> {
  /** Why the last save or post didn't work, for the field it is about. */
  refused: Refusal | null;
  /** Saves what isn't saved, and posts it. */
  post(): void;
}

/** Why a message can't go out yet, or null. */
export function whyNotPost({ channelId, message }: PostedDraft): string | null {
  if (!channelId) return "Pick a channel first.";
  const [issue] = messageIssues(message);
  if (!issue) return null;
  return issue.elementId === null ? issue.message : "Fix what is marked in the message first.";
}

/** The form of something the bot posts and changes later: saving it, posting it, and what stood in the way. */
export function useMessageForm<Draft extends PostedDraft>({ guildId, id, status, saved, save: send }: MessageFormOptions<Draft>): MessageForm<Draft> {
  const [refused, setRefused] = useState<Refusal | null>(null);
  const [posting, startPost] = useActionTransition();

  async function save(draft: Draft) {
    const answer = await send(draft);
    if (!answer.success) return answer;
    setRefused(answer.refused);
    return answer.refused ? { success: false as const, error: answer.refused.text } : { success: true as const, id: answer.id ?? id };
  }
  const form = useSettingsForm<Draft>({ saved, save, done: SAVED[status] });
  const { draft, dirty } = form;

  function change(patch: Partial<Draft>) {
    if ((refused?.field === "channel" && "channelId" in patch) || (refused?.field === "message" && "message" in patch)) setRefused(null);
    form.change(patch);
  }

  function post() {
    startPost(async () => {
      const answer = await requestOrFail(
        async () => {
          const kept = dirty || id === null ? await save(draft) : { success: true as const, id };
          if (!kept.success) return kept;
          form.isSaved(draft);
          if (kept.id === null) throw new Error("A message was saved without an id");
          return postDiscordMessage({ guildId, id: kept.id });
        },
        (error) => ({ success: false as const, error }),
        "StreamWizard didn't answer. Look in Discord to see if your message is there before you try again.",
      );
      if (!answer.success) {
        toast.error(answer.error, { duration: 10_000 });
      } else if (answer.refused) {
        setRefused(answer.refused);
        toast.error(answer.refused.text, { duration: 10_000 });
      } else {
        setRefused(null);
        toast.success(DONE[status]);
      }
    });
  }

  return { ...form, pending: form.pending || posting, change, refused, post };
}
