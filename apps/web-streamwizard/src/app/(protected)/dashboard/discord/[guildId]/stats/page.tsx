import type { Metadata } from "next";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { StatChannels } from "@/components/discord/voice/stat-channels";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";
import { loadStatsPage } from "@/server/discord/voice/page-data";

export const metadata: Metadata = { title: "Discord statistics channels" };

export default async function DiscordStatsPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings, limits } = access;
  const { stats, problems } = await loadStatsPage(server.guild_id);

  return (
    <ServerOptionsProvider options={loadServerOptions(server)}>
      <div className="max-w-3xl space-y-8">
        <FeatureHead access={access} feature="stats" problems={problems} counted />
        <StatChannels
          guildId={server.guild_id}
          stats={stats}
          usage={{ used: stats.length, allowed: limits.max_stat_channels }}
          statsAreOn={settings.stats_enabled}
        />
      </div>
    </ServerOptionsProvider>
  );
}
