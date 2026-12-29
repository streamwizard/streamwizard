import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { LeaveForm } from "@/components/discord/welcome/leave-form";
import { serverIconUrl } from "@/lib/discord/server-icon";
import { savedLeave } from "@/lib/discord/welcome/leave";
import { pictureUploadsEnabled } from "@/server/discord/messages/pictures";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { readExampleMember } from "@/server/discord/welcome/example-member";

export const metadata: Metadata = { title: "Discord leave message" };

export default async function LeaveMessagePage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings } = access;
  const member = await readExampleMember(server.guild_id, server.added_by_discord_user_id);

  return (
    <PartPage access={access} wide>
      <FeatureHead access={access} feature="leave" />
      <Card className="gap-4 p-4">
        <LeaveForm
          guildId={server.guild_id}
          serverName={server.name}
          serverIcon={serverIconUrl(server.guild_id, server.icon_hash)}
          member={member}
          saved={{ channelId: settings.leave_channel_id, message: savedLeave(settings.leave_message), texts: settings.leave_texts }}
          isOn={settings.leave_enabled}
          switchesOn={settings.leave_channel_id === null && !settings.leave_enabled}
          canTest={settings.leave_channel_id !== null && settings.leave_message !== null}
          uploads={pictureUploadsEnabled()}
        />
      </Card>
    </PartPage>
  );
}
