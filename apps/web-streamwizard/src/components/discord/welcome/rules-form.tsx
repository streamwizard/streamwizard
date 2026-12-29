"use client";

import { useMemo } from "react";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import type { BuiltMessage } from "@repo/discord-message";
import { saveDiscordMessage } from "@/actions/discord/messages";
import { startDiscordRules } from "@/actions/discord/welcome";
import { DesignField } from "@/components/discord/messages/design-field";
import { PostBar } from "@/components/discord/messages/post-bar";
import { RefusalNote } from "@/components/discord/messages/refusal-note";
import { useMessageForm, whyNotPost } from "@/components/discord/messages/use-message-form";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { messageVariables } from "@/lib/discord/messages/design";
import { startMessage } from "@/lib/discord/messages/starting-points";
import type { MessageSummary } from "@/lib/discord/messages/view";
import { serverIconChoice } from "@/lib/discord/server-icon";
import { RulesActions } from "./rules-actions";
import { UseOtherMessage } from "./use-other-message";

interface RulesFormProps {
  guildId: string;
  /** Null: no rules yet. The first save makes them. */
  summary: MessageSummary | null;
  saved: { channelId: string | null; message: BuiltMessage };
  posted: { channelId: string; url: string } | null;
  /** Messages that can become the rules. */
  others: { id: string; name: string }[];
  serverName: string;
  serverIcon: string | null;
  streamerName: string;
  workflowButtons: readonly string[];
  twitchRoleIds: readonly string[];
  /** Whether they can put their own pictures on a banner. */
  uploads: boolean;
}

/** The rules: which channel, what they say, and posting them. */
export function RulesForm({ guildId, summary, saved, posted, others, serverName, serverIcon, streamerName, workflowButtons, twitchRoleIds, uploads }: RulesFormProps) {
  const status = summary?.status ?? "draft";
  const variables = useMemo(() => messageVariables({ serverName, streamerName }), [serverName, streamerName]);
  const form = useMessageForm({
    guildId,
    id: summary?.id ?? null,
    status,
    saved,
    save: (draft) => (summary ? saveDiscordMessage({ guildId, id: summary.id, name: summary.name, sendToFollowers: false, ...draft }) : startDiscordRules({ guildId, ...draft })),
  });
  const { draft, dirty, pending, change, refused } = form;

  return (
    <div className="space-y-6">
      {others.length > 0 && <UseOtherMessage guildId={guildId} messages={others} unsaved={dirty} />}
      <SettingsFormFrame
        form={form}
        bar={
          <PostBar
            form={form}
            status={status}
            url={posted?.url ?? null}
            moves={posted !== null && draft.channelId !== null && draft.channelId !== posted.channelId}
            blocked={whyNotPost(draft)}
          />
        }
      >
        <div className="-mx-4 border-b px-4 pb-1">
          <div className="max-w-3xl">
            <SettingRow htmlFor="rules-channel" label="Channel" hint="Where people read them.">
              <div className="w-full min-w-0 space-y-1.5">
                <ChannelPicker id="rules-channel" value={draft.channelId} disabled={pending} create={{ guildId, name: "rules", feature: "welcome" }} onChange={(channelId) => change({ channelId })} />
                <RefusalNote refused={refused} field="channel" />
              </div>
            </SettingRow>
          </div>
        </div>
        <div className="space-y-3">
          <DesignField
            uploads={uploads}
            pictures={[serverIconChoice(serverIcon)]}
            onReset={() => change({ message: startMessage("rules").message })}
            value={draft.message}
            variables={variables}
            workflowButtons={workflowButtons}
            twitchRoleIds={twitchRoleIds}
            disabled={pending}
            onChange={(message) => change({ message })}
          />
          <RefusalNote refused={refused} field="message" />
        </div>
        {summary && <RulesActions guildId={guildId} rules={summary} unsaved={dirty} />}
      </SettingsFormFrame>
    </div>
  );
}
