import { ExternalLink } from "lucide-react";
import { Card } from "@repo/ui/components/ui/card";
import { LocalTime } from "@/components/discord/clips/local-time";
import type { ScheduleInDiscord } from "@/server/discord/schedule/load";

const TWITCH_SCHEDULE_URL = "https://dashboard.twitch.tv/settings/channel/schedule";

interface PlannedStreamsProps {
  schedule: ScheduleInDiscord;
  /** The switch. */
  isOn: boolean;
}

/** The streams that stand in the server's events now. */
export function PlannedStreams({ schedule: { streams, deleted, isChecked }, isOn }: PlannedStreamsProps) {
  return (
    <section className="space-y-3">
      <h2 className="font-medium">In your server&apos;s events now</h2>
      {!isChecked && (
        <p className="text-sm text-amber-700 dark:text-amber-400" role="status" data-record="true">
          Discord didn&apos;t answer, so this is what the bot put there. Reload the page in a minute to see what&apos;s there now.
        </p>
      )}
      {streams.length > 0 ? (
        <Card className="gap-0 overflow-hidden py-0">
          <ul className="divide-y">
            {streams.map(({ eventId, name, startsAt, url }) => (
              <li key={eventId}>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:bg-accent/50 focus-visible:ring-ring/50 flex min-h-14 items-center justify-between gap-4 px-4 py-3 outline-none focus-visible:ring-[3px]"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{name ?? "Planned stream"}</span>
                    <span className="text-muted-foreground block text-xs">
                      <LocalTime at={startsAt} />
                    </span>
                  </span>
                  <ExternalLink aria-hidden className="text-muted-foreground h-4 w-4 shrink-0" />
                  <span className="sr-only">, opens Discord in a new tab</span>
                </a>
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <Card className="text-muted-foreground gap-2 border-dashed p-4 text-sm shadow-none">
          <p data-record="true">
            {isOn
              ? "Nothing yet. Streams on your Twitch schedule for the next two weeks show up here within ten minutes."
              : "Nothing. Switch the schedule on, and your planned streams show up here within ten minutes."}
          </p>
          <p>
            <a href={TWITCH_SCHEDULE_URL} target="_blank" rel="noopener noreferrer" className="text-foreground underline">
              Open your schedule on Twitch
            </a>
          </p>
        </Card>
      )}
      {isOn && deleted > 0 && (
        <p className="text-muted-foreground text-sm">
          {deleted === 1 ? "One planned stream isn't here because somebody deleted its event" : `${deleted} planned streams aren't here because somebody deleted their events`} in
          Discord. The bot doesn&apos;t put {deleted === 1 ? "it" : "them"} back.
        </p>
      )}
    </section>
  );
}
