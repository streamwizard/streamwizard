import type { Metadata } from "next";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { ConnectTwitch } from "@/components/discord/roles/connect-twitch";
import { LiveRoleForm } from "@/components/discord/roles/live-role-form";
import { NeedsTwitch } from "@/components/discord/roles/needs-twitch";
import { RewardRoles } from "@/components/discord/roles/reward-roles";
import { TwitchRolesForm } from "@/components/discord/roles/twitch-roles-form";
import { getPageAuthContext } from "@/lib/auth";
import { loadRolesPage, viewerLinkUrl } from "@/lib/discord/roles/load";
import { discordServerPath } from "@/lib/discord/tabs";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";

export const metadata: Metadata = { title: "Discord roles" };

export default async function DiscordRolesPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings } = access;
  const guildId = server.guild_id;
  const path = discordServerPath(guildId, "roles");
  const page = await loadRolesPage(access, await getPageAuthContext());

  return (
    <ServerOptionsProvider options={loadServerOptions(server)}>
      <div className="space-y-8">
        <ConnectTwitch guildId={guildId} connected={page.connected} channelId={settings.link_channel_id} linkUrl={viewerLinkUrl()} />
        <section className="space-y-3">
          <h2 className="font-medium">Followers, subs, VIPs and mods</h2>
          <FeatureHead access={access} feature="twitch_roles" problems={page.problems.twitch} />
          <NeedsTwitch slots={page.needsTwitch.filter((slot) => page.twitchRoles[slot].roleId !== null)} next={path} />
          <TwitchRolesForm guildId={guildId} enabled={settings.twitch_roles_enabled} roles={page.twitchRoles} needsTwitch={page.needsTwitch} />
        </section>
        <RewardRoles
          guildId={guildId}
          path={path}
          enabled={settings.twitch_roles_enabled}
          rewardRoles={page.rewardRoles}
          rewardUsage={page.rewardUsage}
          rewards={page.rewards}
        />
        <section className="space-y-3">
          <h2 className="font-medium">While you&apos;re live</h2>
          <FeatureHead access={access} feature="live_role" problems={page.problems.live} second />
          <LiveRoleForm guildId={guildId} roleId={settings.live_role_id} enabled={settings.live_role_enabled} streamer={page.streamer} />
        </section>
      </div>
    </ServerOptionsProvider>
  );
}
