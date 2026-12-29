import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { LiveRoleForm } from "@/components/discord/roles/live-role-form";
import { loadLiveRolePage } from "@/lib/discord/roles/load";
import { requireDiscordServer } from "@/server/discord/servers/page";

export const metadata: Metadata = { title: "Discord live role" };

export default async function LiveRolePage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings } = access;
  const { problems, streamer } = await loadLiveRolePage(access);

  return (
    <PartPage access={access}>
      <FeatureHead access={access} feature="live_role" problems={problems} />
      <Card className="p-4">
        <LiveRoleForm guildId={server.guild_id} roleId={settings.live_role_id} enabled={settings.live_role_enabled} streamer={streamer} />
      </Card>
    </PartPage>
  );
}
