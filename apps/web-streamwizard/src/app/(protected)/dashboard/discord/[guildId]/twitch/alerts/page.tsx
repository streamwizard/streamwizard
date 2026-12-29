import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { OtherAlerts } from "@/components/discord/alerts/other-alerts";
import { OwnAlert } from "@/components/discord/alerts/own-alert";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { loadAlertsPage } from "@/server/discord/alerts/load";
import { requireDiscordServer } from "@/server/discord/servers/page";

export const metadata: Metadata = { title: "Discord go-live alerts" };

export default async function DiscordAlertsPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { own, ownChannel, others, usage, problems } = await loadAlertsPage(access);
  const total = others.length + (own ? 1 : 0);
  const taken = [own?.channel, ownChannel, ...others.map((other) => other.channel)].flatMap((known) => known?.broadcasterId ?? []);
  const alertsOn = access.settings.alerts_enabled;
  const shared = { guildId: access.server.guild_id, isLast: total === 1, switchesOn: total === 0 && !alertsOn, alertsOn };

  return (
    <PartPage access={access}>
      {/* The problems of an alert stand with that alert. */}
      <FeatureHead access={access} feature="alerts" problems={problems} />
      <Card className="p-4">
        <OwnAlert {...shared} own={own} ownChannel={ownChannel} hasOthers={others.length > 0} />
      </Card>
      <Card className="p-4">
        <OtherAlerts {...shared} alerts={others} usage={usage} taken={taken} />
      </Card>
    </PartPage>
  );
}
