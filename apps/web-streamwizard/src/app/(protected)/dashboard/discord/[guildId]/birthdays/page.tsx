import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { AskBirthdays } from "@/components/discord/birthdays/ask-birthdays";
import { BirthdaysForm } from "@/components/discord/birthdays/birthdays-form";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { savedBirthday } from "@/lib/discord/birthdays/message";
import { serverIconUrl } from "@/lib/discord/server-icon";
import { loadBirthdayRequest } from "@/server/discord/birthdays/load";
import { pictureUploadsEnabled } from "@/server/discord/messages/pictures";
import { requireDiscordServer } from "@/server/discord/servers/page";

export const metadata: Metadata = { title: "Discord birthdays" };

export default async function BirthdaysPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings, limits } = access;
  const request = await loadBirthdayRequest(server.guild_id);
  const neverSetUp = settings.birthday_channel_id === null && !settings.birthdays_enabled;

  return (
    <PartPage access={access} wide>
      <FeatureHead access={access} feature="birthdays" />
      <AskBirthdays guildId={server.guild_id} count={request.count} messageId={request.messageId} isFull={request.messages >= limits.max_messages} />
      <Card className="gap-4 p-4">
        <BirthdaysForm
          guildId={server.guild_id}
          serverName={server.name}
          serverIcon={serverIconUrl(server.guild_id, server.icon_hash)}
          saved={{
            channelId: settings.birthday_channel_id,
            message: savedBirthday(settings.birthday_message),
            hour: settings.birthday_hour,
            timeZone: neverSetUp ? null : settings.birthday_time_zone,
            ping: settings.birthday_ping,
            roleId: settings.birthday_role_id,
            list: settings.birthday_list,
            serverYears: settings.birthday_server_years,
          }}
          isOn={settings.birthdays_enabled}
          switchesOn={neverSetUp}
          uploads={pictureUploadsEnabled()}
        />
      </Card>
    </PartPage>
  );
}
