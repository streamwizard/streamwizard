import type { CsvCell } from "@/lib/csv";
import { type InviteOverview, type InviteRow, inviteTitle } from "@/lib/discord/invites/overview";
import { type CountableChannels, channelName } from "./channels";
import type { DayPoint } from "./numbers";
import type { ShownChannel } from "./today";

// The files of the Download button. Only totals: never a member, a name of one or an id.

export const EXPORT_KINDS = ["days", "channels", "invites"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

const minutes = (seconds: number): number => Math.round(seconds / 60);
const VOICE = "Time in voice (minutes)";

const COUNTED: Record<DayPoint["counted"], string> = { all: "Whole day", partly: "Part of the day", not: "Not counted", today: "Today so far" };

/** What nobody counted is empty. Of a day that was read back only the messages are known. */
function dayRow({ day, counted, readBack, messages, joins, leaves, voice_seconds }: DayPoint, startedHalfway: boolean): CsvCell[] {
  if (counted === "not") return [day, null, null, null, null, COUNTED.not];
  if (readBack) return [day, messages, null, null, null, "Messages only"];
  return [day, messages, joins, leaves, minutes(voice_seconds), startedHalfway && counted === "all" ? COUNTED.partly : COUNTED[counted]];
}

/** `startDays`: when the counting started. The messages of before it were read back, but not who talked, joined or left. */
export const dayRows = (points: readonly DayPoint[], startDays: readonly string[] = []): CsvCell[][] => [
  ["Date", "Messages", "Joined", "Left", VOICE, "Counted"],
  ...points.map((point) => dayRow(point, startDays.includes(point.day))),
];

/** The channels where something happened, the one with the most messages first. */
export const channelRows = (channels: readonly ShownChannel[], names: CountableChannels): CsvCell[][] => [
  ["Channel", "Messages", VOICE],
  ...channels
    .filter(({ messages, voice_seconds }) => messages + voice_seconds > 0)
    .sort((a, b) => b.messages - a.messages || b.voice_seconds - a.voice_seconds)
    .map((channel) => [channelName(names, channel.channel_id), channel.messages, minutes(channel.voice_seconds)]),
];

/** The address of a link that a member made leads to that member, so without a name it gets a number. */
const isAboutAMember = ({ name, kind }: InviteRow): boolean => name === null && (kind === "link" || kind === "forgotten");

export function inviteRows({ ranked, unknown }: Pick<InviteOverview, "ranked" | "unknown">): CsvCell[][] {
  let nameless = 0;
  return [
    ["Invite link", "Joined"],
    ...ranked.map((row) => [isAboutAMember(row) ? `Link without a name ${++nameless}` : inviteTitle(row), row.joined]),
    ...(unknown.joined > 0 ? [["We don't know which link", unknown.joined]] : []),
  ];
}

const FILE_NAMES: Record<ExportKind, string> = { days: "per-day", channels: "per-channel", invites: "per-invite-link" };

/** "discord-per-day-2026-12-01-to-2026-12-30-Europe-Amsterdam.csv". A zone has a slash in it, which a file name can't have. */
export function exportFileName(kind: ExportKind, { from, to }: { from: string; to: string }, timeZone: string): string {
  const days = from === to ? from : `${from}-to-${to}`;
  return `discord-${FILE_NAMES[kind]}-${days}-${timeZone.replaceAll(/[^A-Za-z0-9_+-]+/g, "-")}.csv`;
}
