import type { Metadata } from "next";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { GivenRolesProvider } from "@/components/discord/parts/given-roles";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { Lobbies } from "@/components/discord/voice/lobbies";
import { MemberCommands } from "@/components/discord/voice/member-commands";
import { StatChannels } from "@/components/discord/voice/stat-channels";
import { VoiceStaffForm } from "@/components/discord/voice/voice-staff-form";
import { loadGivenRoleIds } from "@/server/discord/servers/given-roles";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";
import { loadVoicePage } from "@/server/discord/voice/page-data";

export const metadata: Metadata = { title: "Discord voice and statistics" };

export default async function VoicePage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings, limits } = access;
  const guildId = server.guild_id;
  const { lobbies, staffRoleIds, stats, problems } = await loadVoicePage(guildId);

  return (
    <ServerOptionsProvider options={loadServerOptions(server)}>
      <GivenRolesProvider given={loadGivenRoleIds(settings)}>
        <div className="space-y-8">
          <FeatureHead access={access} feature="voice" problems={problems.voice} counted />
          <Lobbies guildId={guildId} lobbies={lobbies} usage={{ used: lobbies.length, allowed: limits.max_voice_hubs }} voiceIsOn={settings.voice_enabled} />
          {lobbies.length > 0 && <VoiceStaffForm guildId={guildId} staffRoleIds={staffRoleIds} />}
          <MemberCommands />
          <FeatureHead access={access} feature="stats" problems={problems.stats} counted second />
          <StatChannels guildId={guildId} stats={stats} usage={{ used: stats.length, allowed: limits.max_stat_channels }} statsAreOn={settings.stats_enabled} />
        </div>
      </GivenRolesProvider>
    </ServerOptionsProvider>
  );
}
