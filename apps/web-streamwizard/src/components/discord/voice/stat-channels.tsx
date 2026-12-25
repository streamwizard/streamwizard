"use client";

import type { LimitUsage } from "@repo/supabase/queries/discord/servers/limits";
import { isFull, UsageHeading } from "@/components/discord/parts/usage-heading";
import { ChannelName } from "@/components/discord/rooms/channel-name";
import { AddRow, EditableRow } from "@/components/discord/rooms/editable-row";
import { statKind } from "@/lib/discord/voice/stat-text";
import type { StatRow } from "@/server/discord/voice/page-data";
import { StatForm } from "./stat-form";

interface StatChannelsProps {
  guildId: string;
  stats: readonly StatRow[];
  usage: LimitUsage;
  statsAreOn: boolean;
}

/** The voice channels with a number in their name. */
export function StatChannels({ guildId, stats, usage, statsAreOn }: StatChannelsProps) {
  const isFirst = stats.length === 0;
  return (
    <section className="space-y-3">
      <UsageHeading usage={usage} full="You're using all the statistics channels of your plan. Stop one to make room for a new one.">
        Channels with a number
      </UsageHeading>
      <p className="text-muted-foreground text-sm" data-record="true">
        The names change every ten minutes at most, because Discord limits how often a channel can be renamed.
      </p>
      {stats.map((stat) => (
        <EditableRow key={stat.id} title={<ChannelName channelId={stat.channelId} />} detail={`${statKind(stat.saved.kind)?.label ?? ""}${stat.shows === null ? ". The first number comes within about ten minutes." : ""}`} problems={stat.problems}>
          <StatForm guildId={guildId} stat={stat} />
        </EditableRow>
      ))}
      {/* A new key after the first one: from then on the form waits for a press. */}
      <AddRow key={String(isFirst)} label="Add a channel" full={isFull(usage)} startOpen={isFirst}>
        {(close) => <StatForm guildId={guildId} stat={null} switchesOn={isFirst && !statsAreOn} isFirst={isFirst} onDone={close} />}
      </AddRow>
    </section>
  );
}
