import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { RecapForm } from "@/components/discord/clips/recap-form";
import { SyncNotice } from "@/components/discord/clips/sync-notice";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { loadClipSource } from "@/server/discord/clips/load";
import { requireDiscordServer } from "@/server/discord/servers/page";

export const metadata: Metadata = { title: "Discord stream recap" };

export default async function DiscordRecapPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings } = access;
  const { syncsClips, channel } = await loadClipSource(server.user_id);

  return (
    <PartPage access={access}>
      <FeatureHead access={access} feature="recap" />
      {!syncsClips && <SyncNotice>Automatic clip sync is off, so a recap can miss its top clips.</SyncNotice>}
      <Card className="p-4">
        <RecapForm
          guildId={server.guild_id}
          saved={{ channelId: settings.recap_channel_id, text: settings.recap_text ?? "" }}
          channel={channel}
          switchesOn={settings.recap_channel_id === null && !settings.recap_enabled}
        />
      </Card>
    </PartPage>
  );
}
