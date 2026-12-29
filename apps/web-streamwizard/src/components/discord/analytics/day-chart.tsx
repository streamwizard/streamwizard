"use client";

import { type DayMetric, isKnown, LIVE_COLOR, uncountedStart } from "@/lib/discord/analytics/chart";
import { count, type DayPoint, voiceTime } from "@/lib/discord/analytics/numbers";
import { addDays, longDay, shortDay } from "@/lib/discord/analytics/periods";
import { Legend } from "./chart-parts";
import { DAYS, FlowingLine } from "./flowing-line";

const NAMES: Record<DayMetric, string> = {
  messages: "Messages",
  voice_seconds: "Time in voice",
  reactions: "Reactions",
  active_members: "Active members",
  joins: "New members",
};

const EMPTY: Record<DayMetric, string> = {
  messages: "Nobody wrote anything in this time.",
  voice_seconds: "Nobody talked together in a voice channel in this time.",
  reactions: "Nobody reacted to a message in this time.",
  active_members: "Nobody was active in this time.",
  joins: "Nobody joined in this time.",
};

const COUNTED: Record<DayPoint["counted"], string | null> = {
  all: null,
  partly: "We only counted a part of this day.",
  not: "We didn't count on this day.",
  today: "This day isn't over yet.",
};

/** Everything about one day, whichever number the bars show. */
function DayDetails({ point }: { point: DayPoint }) {
  const note = point.readBack ? "From your old messages. We didn't count voice and members yet." : COUNTED[point.counted];
  return (
    <>
      <p className="font-medium">{longDay(point.day)}</p>
      {point.live && <p>You were live</p>}
      {point.counted !== "not" && (
        <ul className="text-muted-foreground tabular-nums">
          <li>{count(point.messages)} messages</li>
          <li>{count(point.reactions)} reactions</li>
          {!point.readBack && <li>{voiceTime(point.voice_seconds)} in voice</li>}
          {point.active_members !== null && <li>{count(point.active_members)} active members</li>}
          {!point.readBack && (
            <li>
              {count(point.joins)} joined, {count(point.leaves)} left
            </li>
          )}
        </ul>
      )}
      {note && <p className="text-muted-foreground max-w-48">{note}</p>}
    </>
  );
}

/** The days of a period, with a dot under the ones with a stream. */
export function DayChart({ points, metric }: { points: DayPoint[]; metric: DayMetric }) {
  const valueOf = (point: DayPoint) => (isKnown(point, metric) ? (point[metric] ?? 0) : null);
  const uncounted = uncountedStart(points, metric);
  const liveDays = points.filter(({ live }) => live).map(({ day }) => day);
  const hasLine = points.some(valueOf);
  const since = uncounted && uncounted.to !== points.at(-1)?.day ? ` We count this since ${shortDay(addDays(uncounted.to, 1))}.` : "";
  return (
    <div className="flex grow flex-col gap-3">
      <FlowingLine
        under={DAYS}
        points={points}
        valueOf={valueOf}
        isTime={metric === "voice_seconds"}
        label={`${NAMES[metric]} per day`}
        details={(point) => <DayDetails point={point} />}
        empty={`${EMPTY[metric]}${since}`}
        liveDays={liveDays}
        uncounted={uncounted}
      />
      {hasLine && (
        <Legend
          items={[
            ...(liveDays.length > 0 ? [{ label: "You were live", color: LIVE_COLOR, shape: "dot" as const }] : []),
            ...(uncounted ? [{ label: "Not counted", color: "var(--muted)" }] : []),
          ]}
        />
      )}
      <DayTable points={points} />
    </div>
  );
}

/** The same numbers for who can't see the chart. */
function DayTable({ points }: { points: DayPoint[] }) {
  return (
    <div className="sr-only">
      <table>
        <caption>Numbers per day</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Messages</th>
            <th scope="col">Time in voice</th>
            <th scope="col">Reactions</th>
            <th scope="col">Active members</th>
            <th scope="col">New members</th>
            <th scope="col">Left</th>
            <th scope="col">Members in total</th>
            <th scope="col">Live</th>
          </tr>
        </thead>
        <tbody>
          {points.map((point) => (
            <tr key={point.day}>
              <th scope="row">{longDay(point.day)}</th>
              <td>{point.counted === "not" ? "Not counted" : count(point.messages)}</td>
              <td>{point.readBack ? "Not counted" : voiceTime(point.voice_seconds)}</td>
              <td>{count(point.reactions)}</td>
              <td>{point.active_members === null ? "Not counted" : count(point.active_members)}</td>
              <td>{point.readBack ? "Not counted" : count(point.joins)}</td>
              <td>{point.readBack ? "Not counted" : count(point.leaves)}</td>
              <td>{point.members === null ? "Not counted" : count(point.members)}</td>
              <td>{point.live ? "Yes" : "No"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
