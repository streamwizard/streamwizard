import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { ClipRules } from "@/components/discord/clips/clip-rules";
import { PostedClips } from "@/components/discord/clips/posted-clips";
import { SyncNotice } from "@/components/discord/clips/sync-notice";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { loadClips } from "@/server/discord/clips/load";
import { requireDiscordServer } from "@/server/discord/servers/page";

export const metadata: Metadata = { title: "Discord clips" };

export default async function DiscordClipsPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings, limits } = access;
  const guildId = server.guild_id;
  const { rules, folders, posted, syncsClips, channel } = await loadClips(server);

  return (
    <PartPage access={access}>
      {/* The problems of a rule stand with that rule. */}
      <FeatureHead access={access} feature="clips" problems={[]} />
      {!syncsClips && <SyncNotice>Automatic clip sync is off, so a new clip only gets to Discord after you sync your clips yourself.</SyncNotice>}
      <Card className="p-4">
        <ClipRules guildId={guildId} rules={rules} allowed={limits.max_clip_rules} enabled={settings.clips_enabled} folders={folders} channel={channel} />
      </Card>
      <Card className="p-4">
        <PostedClips guildId={guildId} posted={posted} />
      </Card>
    </PartPage>
  );
}
