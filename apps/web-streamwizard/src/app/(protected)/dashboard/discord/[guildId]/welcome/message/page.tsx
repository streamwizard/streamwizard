import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { DoMore } from "@/components/discord/parts/do-more";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { WelcomeForm } from "@/components/discord/welcome/welcome-form";
import { serverIconUrl } from "@/lib/discord/server-icon";
import { savedWelcome } from "@/lib/discord/welcome/message";
import { pictureUploadsEnabled } from "@/server/discord/messages/pictures";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { readExampleMember } from "@/server/discord/welcome/example-member";

export const metadata: Metadata = { title: "Discord join message" };

export default async function WelcomeMessagePage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings } = access;
  const member = await readExampleMember(server.guild_id, server.added_by_discord_user_id);

  return (
    <PartPage access={access} wide>
      <FeatureHead access={access} feature="welcome" />
      <Card className="gap-4 p-4">
        <WelcomeForm
          guildId={server.guild_id}
          serverName={server.name}
          serverIcon={serverIconUrl(server.guild_id, server.icon_hash)}
          member={member}
          saved={{ channelId: settings.welcome_channel_id, message: savedWelcome(settings.welcome_message), texts: settings.welcome_texts }}
          isOn={settings.welcome_enabled}
          switchesOn={settings.welcome_channel_id === null && !settings.welcome_enabled}
          canTest={settings.welcome_channel_id !== null && settings.welcome_message !== null}
          uploads={pictureUploadsEnabled()}
        />
      </Card>
      <DoMore guildId={server.guild_id} page="welcome" />
    </PartPage>
  );
}
