import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { WelcomeForm } from "@/components/discord/welcome/welcome-form";
import { savedWelcome } from "@/lib/discord/welcome/message";
import { discordServerPath } from "@/lib/discord/tabs";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";

export const metadata: Metadata = { title: "Discord welcome message" };

export default async function WelcomePage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings } = access;
  const message = savedWelcome(settings.welcome_message);

  return (
    // Not awaited: only the pickers wait for Discord.
    <ServerOptionsProvider options={loadServerOptions(server)}>
      <div className="space-y-6">
        <div className="space-y-2">
          <Link
            href={discordServerPath(server.guild_id, "messages")}
            className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1.5 text-sm md:min-h-0"
            data-record="true"
          >
            <ArrowLeft aria-hidden className="h-4 w-4" />
            All messages
          </Link>
          <h2 className="text-lg font-medium" data-record="true">
            When somebody joins
          </h2>
        </div>
        <WelcomeForm
          guildId={server.guild_id}
          serverName={server.name}
          saved={{ channelId: settings.welcome_channel_id, message, roleId: settings.join_role_id }}
          isOn={settings.welcome_enabled || settings.join_role_enabled}
          canTest={settings.welcome_channel_id !== null && settings.welcome_message !== null}
          welcomeHead={<FeatureHead access={access} feature="welcome" />}
          roleHead={<FeatureHead access={access} feature="join_role" second />}
        />
      </div>
    </ServerOptionsProvider>
  );
}
