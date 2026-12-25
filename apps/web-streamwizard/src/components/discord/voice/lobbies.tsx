"use client";

import type { LimitUsage } from "@repo/supabase/queries/discord/servers/limits";
import { isFull, UsageHeading } from "@/components/discord/parts/usage-heading";
import { ChannelName } from "@/components/discord/rooms/channel-name";
import { AddRow, EditableRow } from "@/components/discord/rooms/editable-row";
import { exampleChannelName } from "@/lib/discord/voice/name-example";
import type { LobbyRow } from "@/server/discord/voice/page-data";
import { LobbyForm } from "./lobby-form";

interface LobbiesProps {
  guildId: string;
  lobbies: readonly LobbyRow[];
  usage: LimitUsage;
  voiceIsOn: boolean;
}

function lobbyDetail({ saved: { nameTemplate, userLimit } }: LobbyRow): string {
  const size = userLimit === null ? "no limit" : userLimit === 1 ? "1 person" : `${userLimit} people`;
  return `New channels like "${exampleChannelName(nameTemplate)}", ${size}`;
}

/** The voice channels that give people one of their own. */
export function Lobbies({ guildId, lobbies, usage, voiceIsOn }: LobbiesProps) {
  const isFirst = lobbies.length === 0;
  return (
    <section className="space-y-3">
      <UsageHeading usage={usage} full="You're using all the lobbies of your plan. Delete one to make room for a new one.">
        Lobbies
      </UsageHeading>
      {lobbies.map((lobby) => (
        <EditableRow key={lobby.id} title={<ChannelName channelId={lobby.saved.channelId} />} detail={lobbyDetail(lobby)} problems={lobby.problems}>
          <LobbyForm guildId={guildId} lobby={lobby} />
        </EditableRow>
      ))}
      {/* A new key after the first one: from then on the form waits for a press. */}
      <AddRow key={String(isFirst)} label="Add a lobby" full={isFull(usage)} startOpen={isFirst}>
        {(close) => <LobbyForm guildId={guildId} lobby={null} switchesOn={isFirst && !voiceIsOn} isFirst={isFirst} onDone={close} />}
      </AddRow>
    </section>
  );
}
