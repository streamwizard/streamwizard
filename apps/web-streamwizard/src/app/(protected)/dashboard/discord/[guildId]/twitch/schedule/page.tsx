import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { PlannedStreams } from "@/components/discord/schedule/planned-streams";
import { loadSchedule } from "@/server/discord/schedule/load";
import { requireDiscordServer } from "@/server/discord/servers/page";

export const metadata: Metadata = { title: "Stream schedule in Discord" };

export default async function DiscordSchedulePage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const schedule = await loadSchedule(access.server.guild_id);

  return (
    <PartPage access={access}>
      <FeatureHead access={access} feature="schedule" />
      <Card className="p-4">
        <PlannedStreams schedule={schedule} isOn={access.settings.schedule_enabled} />
      </Card>
    </PartPage>
  );
}
