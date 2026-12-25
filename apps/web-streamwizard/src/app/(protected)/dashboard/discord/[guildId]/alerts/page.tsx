import type { Metadata } from "next";
import { OtherAlerts } from "@/components/discord/alerts/other-alerts";
import { OwnAlert } from "@/components/discord/alerts/own-alert";
import { Notice } from "@/components/discord/notice";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { loadAlertsPage } from "@/server/discord/alerts/load";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";

export const metadata: Metadata = { title: "Go-live alerts" };

export default async function DiscordAlertsPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const guildId = access.server.guild_id;
  const isOn = access.settings.alerts_enabled;
  const { own, ownChannel, others, usage, problems } = await loadAlertsPage(access);
  const total = others.length + (own ? 1 : 0);
  const taken = [own?.channel, ownChannel, ...others.map(({ channel }) => channel)].flatMap((channel) => channel?.broadcasterId ?? []);
  const shared = { guildId, isLast: total === 1, switchesOn: total === 0 && !isOn, alertsOn: isOn };

  return (
    <ServerOptionsProvider options={loadServerOptions(access.server)}>
      <div className="space-y-8">
        <div className="space-y-3">
          <FeatureHead access={access} feature="alerts" problems={problems} />
          {isOn && total === 0 && (
            <Notice>
              <p data-record="true">Alerts are on, but the bot doesn&apos;t know where to post yet. Pick a channel below and save.</p>
            </Notice>
          )}
          {!isOn && total > 0 && (
            <Notice>
              <p data-record="true">Alerts are off, so the bot posts none of these. Use the switch above to start.</p>
            </Notice>
          )}
        </div>
        <section className="space-y-3">
          <h2 className="font-medium">Your channel</h2>
          <OwnAlert {...shared} own={own} ownChannel={ownChannel} />
        </section>
        <OtherAlerts {...shared} alerts={others} usage={usage} taken={taken} />
      </div>
    </ServerOptionsProvider>
  );
}
