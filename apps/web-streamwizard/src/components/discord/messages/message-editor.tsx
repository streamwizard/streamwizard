"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import type { BuiltMessage } from "@repo/discord-message";
import { Card, Input } from "@repo/ui";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { postDiscordMessage, saveDiscordMessage } from "@/actions/discord/messages";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { MESSAGE_NAME_MAX, messageIssues, type MessageStatus, messageVariables } from "@/lib/discord/messages/design";
import type { Refusal } from "@/lib/discord/messages/refusal";
import type { MessageSummary } from "@/lib/discord/messages/view";
import { DesignField } from "./design-field";
import { PostCard } from "./post-card";
import { RefusalNote } from "./refusal-note";

/** What happened, by what Discord had before. */
const DONE: Record<MessageStatus, string> = {
  draft: "Posted. Go have a look in Discord.",
  partly: "Posted the rest. All of it is in Discord now.",
  posted: "Updated in Discord.",
  changed: "Updated in Discord.",
};

interface MessageDraft {
  name: string;
  channelId: string | null;
  message: BuiltMessage;
}

interface MessageEditorProps {
  guildId: string;
  summary: MessageSummary;
  saved: MessageDraft;
  posted: { channelId: string; url: string } | null;
  serverName: string;
  streamerName: string;
  workflowButtons: readonly string[];
  twitchRoleIds: readonly string[];
}

function whyNotPost({ name, channelId, message }: MessageDraft): string | null {
  if (!name.trim()) return "Give it a name first.";
  if (!channelId) return "Pick a channel first.";
  const [issue] = messageIssues(message);
  if (!issue) return null;
  return issue.elementId === null ? issue.message : "Fix what is marked in the message first.";
}

/** One message: its name and channel, what it says, and posting it. */
export function MessageEditor({ guildId, summary, saved, posted, serverName, streamerName, workflowButtons, twitchRoleIds }: MessageEditorProps) {
  const { id, status, times } = summary;
  const [refused, setRefused] = useState<Refusal | null>(null);
  const [posting, startPost] = useActionTransition();
  const variables = useMemo(() => messageVariables({ serverName, streamerName }), [serverName, streamerName]);

  async function save(draft: MessageDraft) {
    const answer = await saveDiscordMessage({ guildId, id, ...draft });
    if (!answer.success) return answer;
    setRefused(answer.refused);
    return answer.refused ? { success: false as const, error: answer.refused.text } : answer;
  }
  const form = useSettingsForm<MessageDraft>({ saved, save, done: "Saved." });
  const { draft, dirty } = form;
  const pending = form.pending || posting;

  function change(patch: Partial<MessageDraft>) {
    if ((refused?.field === "channel" && "channelId" in patch) || (refused?.field === "message" && "message" in patch)) setRefused(null);
    form.change(patch);
  }

  function post() {
    startPost(async () => {
      const answer = await requestOrFail(
        async () => {
          const kept = dirty ? await save(draft) : null;
          return kept?.success === false ? kept : postDiscordMessage({ guildId, id });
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

  return (
    <SettingsFormFrame form={{ ...form, pending }} sticky>
      <div className="space-y-6">
        <PostCard
          status={status}
          timed={times.some(({ enabled }) => enabled)}
          url={posted?.url ?? null}
          moves={posted !== null && draft.channelId !== null && draft.channelId !== posted.channelId}
          unsaved={dirty}
          blocked={whyNotPost(draft)}
          pending={pending}
          onPost={post}
        />

        <Card className="gap-0 divide-y p-4">
          <SettingRow htmlFor="message-name" label="Name" hint="Only you see it, in your list.">
            <Input
              id="message-name"
              className="h-11 md:h-9"
              value={draft.name}
              maxLength={MESSAGE_NAME_MAX}
              placeholder="Rules"
              disabled={pending}
              onChange={(event) => change({ name: event.target.value })}
              onBlur={() => draft.name !== draft.name.trim() && change({ name: draft.name.trim() })}
            />
          </SettingRow>
          <SettingRow htmlFor="message-channel" label="Channel" hint="Where the bot posts it.">
            <div className="w-full min-w-0 space-y-1.5">
              <ChannelPicker id="message-channel" value={draft.channelId} disabled={pending} onChange={(channelId) => change({ channelId })} />
              <RefusalNote refused={refused} field="channel" />
            </div>
          </SettingRow>
        </Card>

        <section className="space-y-3">
          <div>
            <h3 className="font-medium" data-record="true">
              Message
            </h3>
            <p className="text-muted-foreground text-sm" data-record="true">
              This is how it looks in Discord.
            </p>
          </div>
          <DesignField
            value={draft.message}
            variables={variables}
            workflowButtons={workflowButtons}
            twitchRoleIds={twitchRoleIds}
            disabled={pending}
            onChange={(message) => change({ message })}
          />
          <RefusalNote refused={refused} field="message" />
        </section>
      </div>
    </SettingsFormFrame>
  );
}
