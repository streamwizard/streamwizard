"use client";

import { useMemo } from "react";
import type { BuiltMessage } from "@repo/discord-message";
import { Card, Input } from "@repo/ui";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { saveDiscordMessage } from "@/actions/discord/messages";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { FollowersSwitch } from "@/components/discord/parts/followers-switch";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { MESSAGE_NAME_MAX, messageVariables } from "@/lib/discord/messages/design";
import type { MessageSummary } from "@/lib/discord/messages/view";
import { serverIconChoice } from "@/lib/discord/server-icon";
import { DesignField } from "./design-field";
import { PostBar } from "./post-bar";
import { RefusalNote } from "./refusal-note";
import { useMessageForm, whyNotPost } from "./use-message-form";

interface MessageDraft {
  name: string;
  channelId: string | null;
  sendToFollowers: boolean;
  message: BuiltMessage;
}

interface MessageEditorProps {
  guildId: string;
  summary: MessageSummary;
  saved: MessageDraft;
  posted: { channelId: string; url: string } | null;
  serverName: string;
  serverIcon: string | null;
  streamerName: string;
  workflowButtons: readonly string[];
  twitchRoleIds: readonly string[];
  /** Whether they can put their own pictures on a banner. */
  uploads: boolean;
}

/** One message: its name and channel, what it says, and posting it. */
export function MessageEditor({ guildId, summary, saved, posted, serverName, serverIcon, streamerName, workflowButtons, twitchRoleIds, uploads }: MessageEditorProps) {
  const { id, status, times } = summary;
  const variables = useMemo(() => messageVariables({ serverName, streamerName }), [serverName, streamerName]);
  const form = useMessageForm<MessageDraft>({ guildId, id, status, saved, save: (draft) => saveDiscordMessage({ guildId, id, ...draft }) });
  const { draft, pending, change, refused } = form;

  return (
    <Card className="p-4">
      <SettingsFormFrame
        form={form}
        bar={
          <PostBar
            form={form}
            status={status}
            timed={times.some(({ enabled }) => enabled)}
            url={posted?.url ?? null}
            moves={posted !== null && draft.channelId !== null && draft.channelId !== posted.channelId}
            blocked={draft.name.trim() ? whyNotPost(draft) : "Give it a name first."}
          />
        }
      >
        <div className="-mx-4 border-b px-4 pb-1">
          <div className="max-w-3xl">
            <SettingRow htmlFor="message-name" label="Name" hint="Only you see it, in your list.">
              <Input
                id="message-name"
                className="h-11 md:h-9"
                value={draft.name}
                maxLength={MESSAGE_NAME_MAX}
                placeholder="Links"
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
            <FollowersSwitch
              id="message-followers"
              channelId={draft.channelId}
              checked={draft.sendToFollowers}
              disabled={pending}
              hint='They get it when you post it, and your updates too. Discord then shows "(edited)" under it. Not when it goes out by itself.'
              onChange={(sendToFollowers) => change({ sendToFollowers })}
            />
          </div>
        </div>
        <div className="space-y-3">
          <DesignField
            uploads={uploads}
            pictures={[serverIconChoice(serverIcon)]}
            value={draft.message}
            variables={variables}
            workflowButtons={workflowButtons}
            twitchRoleIds={twitchRoleIds}
            disabled={pending}
            onChange={(message) => change({ message })}
          />
          <RefusalNote refused={refused} field="message" />
        </div>
      </SettingsFormFrame>
    </Card>
  );
}
