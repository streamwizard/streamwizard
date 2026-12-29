"use client";

import type { AnalyticsStream } from "@repo/supabase/queries/discord/servers/analytics";
import { Button, Dialog, DialogTrigger } from "@repo/ui";
import { count, voiceTime } from "@/lib/discord/analytics/numbers";
import { WindowContent } from "./window-content";

/** What happened in the server during each of the last streams. */
export function StreamsWindow({ streams, sinceAt, timeZone }: { streams: AnalyticsStream[]; sinceAt: string | null; timeZone: string }) {
  const from = sinceAt === null ? 0 : Date.parse(sinceAt);
  const startedAt = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-11 self-start md:h-8">
          Show your streams
        </Button>
      </DialogTrigger>
      <WindowContent title="Your server during your streams" description="The newest one first. A stream that dropped and came back counts as one.">
        <ul className="max-h-[70dvh] divide-y overflow-y-auto pr-2">
          {streams.map(({ stream_id, title, started_at, ended_at, messages, voice_seconds, joins }) => (
            <li key={stream_id} className="space-y-1 py-3 first:pt-0">
              <p className="text-sm font-medium [overflow-wrap:anywhere]">{title || "Stream without a title"}</p>
              <p className="text-muted-foreground text-xs">
                {startedAt.format(new Date(started_at))}, {voiceTime((Date.parse(ended_at) - Date.parse(started_at)) / 1000)} long
              </p>
              <p className="text-sm tabular-nums">
                {count(messages)} {messages === 1 ? "message" : "messages"}
                {/* Of a stream from before the counting only the messages are known. */}
                {Date.parse(ended_at) > from && `, ${voiceTime(voice_seconds)} in voice, ${count(joins)} new ${joins === 1 ? "member" : "members"}`}
              </p>
            </li>
          ))}
        </ul>
      </WindowContent>
    </Dialog>
  );
}
