import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { ConnectTwitch } from "@/components/discord/roles/connect-twitch";
import { NeedsTwitch } from "@/components/discord/roles/needs-twitch";
import { RewardRoles } from "@/components/discord/roles/reward-roles";
import { TwitchRolesForm } from "@/components/discord/roles/twitch-roles-form";
import { getPageAuthContext } from "@/lib/auth";
import { discordServerPath } from "@/lib/discord/pages";
import { loadRolesPage, viewerLinkUrl } from "@/lib/discord/roles/load";
import { requireDiscordServer } from "@/server/discord/servers/page";

export const metadata: Metadata = { title: "Discord Twitch roles" };

export default async function DiscordRolesPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings } = access;
  const guildId = server.guild_id;
  const enabled = settings.twitch_roles_enabled;
  const path = discordServerPath(guildId, "twitch/roles");
  const page = await loadRolesPage(access, await getPageAuthContext());

  return (
    <PartPage access={access}>
      <FeatureHead access={access} feature="twitch_roles" problems={page.problems} />
      <NeedsTwitch slots={page.needsTwitch.filter((slot) => page.twitchRoles[slot].roleId !== null)} next={path} />
      <Card className="p-4">
        <section className="space-y-3">
          <h3 className="text-sm font-medium" data-record="true">
            Who gets which role
          </h3>
          <TwitchRolesForm guildId={guildId} enabled={enabled} roles={page.twitchRoles} needsTwitch={page.needsTwitch} />
        </section>
      </Card>
      <Card className="p-4">
        <ConnectTwitch guildId={guildId} connected={page.connected} channelId={settings.link_channel_id} linkUrl={viewerLinkUrl()} />
      </Card>
      <Card className="p-4">
        <RewardRoles guildId={guildId} path={path} enabled={enabled} rewardRoles={page.rewardRoles} rewardUsage={page.rewardUsage} rewards={page.rewards} />
      </Card>
    </PartPage>
  );
}
