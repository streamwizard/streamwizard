import type { Metadata } from "next";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PlannedStreams } from "@/components/discord/schedule/planned-streams";
import { loadSchedule } from "@/server/discord/schedule/load";
import { requireDiscordServer } from "@/server/discord/servers/page";

export const metadata: Metadata = { title: "Stream schedule in Discord" };

const HOW_IT_WORKS = [
  "Every stream on your Twitch schedule for the next two weeks gets an event in your server, 25 at most.",
  "Change, move or cancel a stream on Twitch, and the event follows.",
  "Streams during your Twitch vacation are left out.",
  "Switch this off, and the events that haven't started go away.",
];

export default async function DiscordSchedulePage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const schedule = await loadSchedule(access.server.guild_id);

  return (
    <div className="space-y-8">
      <FeatureHead access={access} feature="schedule" />
      <PlannedStreams schedule={schedule} isOn={access.settings.schedule_enabled} />
      <section className="space-y-3">
        <h2 className="font-medium">How it works</h2>
        <ul className="text-muted-foreground list-disc space-y-1.5 pl-5 text-sm" data-record="true">
          {HOW_IT_WORKS.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
