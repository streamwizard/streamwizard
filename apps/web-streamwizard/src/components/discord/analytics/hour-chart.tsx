import { count, type HourPoint, voiceTime } from "@/lib/discord/analytics/numbers";
import { clock } from "@/lib/discord/analytics/week";
import { FlowingLine, HOURS } from "./flowing-line";

export type HourMetric = "messages" | "voice_seconds";

const EMPTY: Record<HourMetric, string> = {
  messages: "Nobody wrote anything yet today.",
  voice_seconds: "Nobody talked together in a voice channel yet today.",
};

interface HourChartProps {
  points: HourPoint[];
  metric: HourMetric;
  /** The hour it is now. The line stops there. */
  until: number;
}

/** The hours of today. The ones that still have to come are empty, so it doesn't look like it got quiet. */
export const HourChart = ({ points, metric, until }: HourChartProps) => (
  <FlowingLine
    points={points}
    under={HOURS}
    valueOf={(point) => (point.hour > until ? null : point[metric])}
    isTime={metric === "voice_seconds"}
    label={metric === "voice_seconds" ? "Time in voice per hour" : "Messages per hour"}
    empty={EMPTY[metric]}
    details={(point) => (
      <>
        <p className="font-medium">
          {clock(point.hour)} to {clock(point.hour + 1)}
        </p>
        {point.hour > until ? (
          <p className="text-muted-foreground">Still to come</p>
        ) : (
          <ul className="text-muted-foreground tabular-nums">
            <li>{count(point.messages)} messages</li>
            <li>{voiceTime(point.voice_seconds)} in voice</li>
          </ul>
        )}
      </>
    )}
  />
);
