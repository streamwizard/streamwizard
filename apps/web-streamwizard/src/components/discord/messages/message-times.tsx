"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@repo/ui";
import type { LimitUsage } from "@repo/supabase/queries/discord/servers/limits";
import { localClock } from "@repo/workflows/schedule/schedule";
import { isFull, UsageHeading } from "@/components/discord/parts/usage-heading";
import type { MessageTime } from "@/lib/discord/messages/view";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import { type TimeDraft, TimeForm } from "./time-form";
import { TimeRow } from "./time-row";

interface MessageTimesProps {
  guildId: string;
  messageId: string;
  /** Where the message goes, as it is saved. */
  channelId: string | null;
  times: MessageTime[];
  /** Of every message in the server together. */
  usage: LimitUsage;
}

/** Every day at 20:00 on their own clock, in the channel of the message. */
function newTime(channelId: string | null): TimeDraft {
  const timeZone = browserTimeZone();
  const { weekday, date } = localClock(new Date(), timeZone);
  return { timing: { everyMinutes: 1440, weekday, date, time: "20:00", timeZone }, channelId, deletePrevious: true };
}

/** When the message goes out by itself. */
export function MessageTimes({ guildId, messageId, channelId, times, usage }: MessageTimesProps) {
  const [adding, setAdding] = useState<TimeDraft | null>(null);

  return (
    <section className="space-y-3">
      <UsageHeading usage={usage} full="You're using all the timed messages of your plan. Delete one, here or at another message, to add another.">
        Send it by itself
      </UsageHeading>
      <p className="text-muted-foreground text-sm" data-record="true">
        For a reminder that comes back, like your schedule or your links. Each time the bot sends a new message, the way this one is saved. The number counts the times of all your messages together.
      </p>
      {times.length > 0 && (
        <ul className="space-y-3">
          {times.map((time) => (
            // A new key when the bot or somebody else switched it: the switch keeps its own state.
            <TimeRow key={`${time.id}-${time.enabled}`} guildId={guildId} messageId={messageId} time={time} />
          ))}
        </ul>
      )}
      {adding ? (
        <TimeForm guildId={guildId} messageId={messageId} id={null} saved={adding} isOn onDone={() => setAdding(null)} />
      ) : (
        !isFull(usage) && (
          <Button variant="outline" className="h-11 md:h-9" onClick={() => setAdding(newTime(channelId))}>
            <Plus aria-hidden className="h-4 w-4" />
            Pick a time
          </Button>
        )
      )}
    </section>
  );
}
