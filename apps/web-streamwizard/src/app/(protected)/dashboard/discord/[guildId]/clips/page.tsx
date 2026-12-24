import type { Metadata } from "next";
import Link from "next/link";
import { ClipRules } from "@/components/discord/clips/clip-rules";
import { PostedClips } from "@/components/discord/clips/posted-clips";
import { RecapForm } from "@/components/discord/clips/recap-form";
import { Notice } from "@/components/discord/notice";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { loadClips } from "@/server/discord/clips/load";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";

export const metadata: Metadata = { title: "Discord clips and recap" };

export default async function DiscordClipsPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings, limits } = access;
  const guildId = server.guild_id;
  const { rules, folders, posted, syncsClips, channel } = await loadClips(server);

  return (
    // Not awaited: only the channel pickers wait for Discord.
    <ServerOptionsProvider options={loadServerOptions(server)}>
      <div className="space-y-10">
        <section className="space-y-3">
          <h2 className="font-medium">Clips</h2>
          {!syncsClips && (
            <Notice>
              <p data-record="true">
                Automatic clip sync is off, so a new clip only gets to Discord after you sync your clips yourself, and a recap can miss its top clips.{" "}
                <Link href="/dashboard/settings/preferences" className="underline">
                  Turn it on in your settings
                </Link>
                .
              </p>
            </Notice>
          )}
          {/* The problems of a rule stand with that rule. */}
          <FeatureHead access={access} feature="clips" problems={[]} />
          {settings.clips_enabled && rules.length === 0 && (
            <Notice>
              <p data-record="true">Clips are on, but nothing goes out yet. Pick a channel below and save.</p>
            </Notice>
          )}
          <ClipRules guildId={guildId} rules={rules} allowed={limits.max_clip_rules} enabled={settings.clips_enabled} folders={folders} channel={channel} />
          <PostedClips guildId={guildId} posted={posted} />
        </section>
        <section className="space-y-3">
          <h2 className="font-medium">After your stream</h2>
          <FeatureHead access={access} feature="recap" second />
          <RecapForm
            guildId={guildId}
            saved={{ channelId: settings.recap_channel_id, text: settings.recap_text ?? "" }}
            channel={channel}
            switchesOn={settings.recap_channel_id === null && !settings.recap_enabled}
          />
        </section>
      </div>
    </ServerOptionsProvider>
  );
}
