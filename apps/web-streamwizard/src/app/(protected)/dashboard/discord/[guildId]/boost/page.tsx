import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { BoostForm } from "@/components/discord/welcome/boost-form";
import { serverIconUrl } from "@/lib/discord/server-icon";
import { savedBoost } from "@/lib/discord/welcome/boost";
import { pictureUploadsEnabled } from "@/server/discord/messages/pictures";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { readExampleMember } from "@/server/discord/welcome/example-member";

export const metadata: Metadata = { title: "Discord boost message" };

export default async function BoostMessagePage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings } = access;
  const member = await readExampleMember(server.guild_id, server.added_by_discord_user_id);

  return (
    <PartPage access={access} wide>
      <FeatureHead access={access} feature="boost" />
      <Card className="gap-4 p-4">
        <BoostForm
          guildId={server.guild_id}
          serverName={server.name}
          serverIcon={serverIconUrl(server.guild_id, server.icon_hash)}
          member={member}
          saved={{ channelId: settings.boost_channel_id, message: savedBoost(settings.boost_message), texts: settings.boost_texts }}
          isOn={settings.boost_enabled}
          switchesOn={settings.boost_channel_id === null && !settings.boost_enabled}
          canTest={settings.boost_channel_id !== null && settings.boost_message !== null}
          uploads={pictureUploadsEnabled()}
        />
      </Card>
    </PartPage>
  );
}
