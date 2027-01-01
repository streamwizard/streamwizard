import { EmbedBuilder } from "discord.js";
import type { MemberData, MemberRow } from "@repo/supabase/queries/discord/member-data";
import { formatDuration, formatNumber } from "@/lib/activity/activity-format";
import { DISCORD_BLURPLE } from "@/lib/branding";
import { env } from "@/lib/env";
import { dateInWords } from "@/modules/birthdays/dates";

/** Where people tell us, and not the streamer, that something is wrong with the bot. Discord wants every bot to have one. */
export const CONTACT = "support@streamwizard.org";

export interface MemberPrivacy {
  /** Whether this is StreamWizard's own server. */
  own: boolean;
  /** Whether this server counts how active each member is. */
  counts: boolean;
  /** Whether this member said no to that. */
  optedOut: boolean;
  data: ReadonlyMap<MemberData, MemberRow[]>;
}

const site = (path: string): string => new URL(path, env.NEXT_PUBLIC_BASE_URL).href;

const HOW_WE_COUNT = {
  own:
    "Yes. We count how many messages you send, how many reactions you give and get, and how long you talk in voice, per day. Never what you write. " +
    "Everybody here can see it with `/rank`, `/leaderboard` and `/recap`. It goes after 13 months, or when you leave.",
  streamer:
    "Yes. The people who run this server count how many messages you send, how many reactions you give and how long you talk in voice, per day. Never what you write, or in which channel. " +
    "They see it on their dashboard, and it can be on the list of `/leaderboard`. It goes after 90 days, or when you leave.",
  no: "No, this server doesn't count how active each member is.",
  optedOut: "No. You said you don't want that, so nothing new is counted here.",
};

const sum = (rows: MemberRow[], column: string): number => rows.reduce((total, row) => total + Number(row[column] ?? 0), 0);

/** The numbers themselves, because "90 days of activity" tells nobody anything. */
function activityLine(what: string, rows: MemberRow[]): string {
  const first = rows.map((row) => String(row.activity_date)).sort()[0]!;
  const since = `<t:${Date.parse(`${first}T12:00:00Z`) / 1000}:D>`;
  const [messages, reactions] = [formatNumber(sum(rows, "messages_sent")), formatNumber(sum(rows, "reactions_added"))];
  return `${what}: ${messages} messages, ${reactions} reactions and ${formatDuration(sum(rows, "voice_seconds"))} in voice since ${since}`;
}

/** One line per kind of thing we have, and nothing about what we don't have. */
export function whatWeKeep(data: MemberPrivacy["data"]): string[] {
  const lines = new Map<string, { single: boolean; things: Set<unknown> }>();
  const activity: string[] = [];
  const others: string[] = [];
  for (const [{ key, what, per, single }, rows] of data) {
    // Whether somebody is counted has a place of its own in the answer.
    if (rows.length === 0 || key === "discord_activity_opt_outs") continue;
    if (key === "discord_daily_activity") {
      activity.push(activityLine(what, rows));
      continue;
    }
    if (key === "discord_birthday") {
      for (const { month, day } of rows) others.push(`${what}: ${dateInWords({ month: Number(month), day: Number(day) })}`);
      continue;
    }
    const line = lines.get(what) ?? { single: single === true, things: new Set() };
    rows.forEach((row, index) => line.things.add(per ? row[per] : `${key} ${index}`));
    lines.set(what, line);
  }
  return [...activity, ...others, ...[...lines].map(([what, { single, things }]) => (single ? what : `${what}: ${formatNumber(things.size)}`))];
}

/** Whether there is something /privacy delete deletes. */
export const hasSomethingToDelete = (data: MemberPrivacy["data"]): boolean => [...data].some(([{ onDelete }, rows]) => onDelete === "deleted" && rows.length > 0);

export const hasAnything = (data: MemberPrivacy["data"]): boolean => [...data.values()].some((rows) => rows.length > 0);

export function privacyOverview({ own, counts, optedOut, data }: MemberPrivacy): EmbedBuilder {
  const lines = whatWeKeep(data);
  const counting = optedOut ? HOW_WE_COUNT.optedOut : !counts ? HOW_WE_COUNT.no : own ? HOW_WE_COUNT.own : HOW_WE_COUNT.streamer;
  return new EmbedBuilder()
    .setTitle("What StreamWizard keeps about you in this server")
    .setDescription(lines.length > 0 ? lines.map((line) => `• ${line}`).join("\n") : "Nothing right now.")
    .setColor(DISCORD_BLURPLE)
    .addFields(
      { name: "Is your activity counted?", value: counting },
      {
        name: "Want something gone?",
        value:
          "The button below deletes your activity here, and your birthday if you filled it in. " +
          `You undo a connected Twitch account on [this page](${site("/discord/link")}). ` +
          `For tickets and anything else, ask the people who run this server, or email ${CONTACT}. ` +
          "That is also the place for what isn't on this list, like what a workflow of the streamer saved when you used a command.",
      },
      { name: "Something wrong with this bot?", value: `Tell us: ${CONTACT}. Everything about your data is in our [privacy policy](${site("/privacy-policy")}).` },
    )
    .setFooter({ text: "Only you can see this." });
}

/** The biggest file every server takes. */
const MAX_BYTES = 8 * 1024 * 1024;

/** Everything we have, as a file. Null when Discord wouldn't take it. */
export function privacyFile(server: { id: string; name: string }, discordUserId: string, data: MemberPrivacy["data"], madeAt = new Date()): Buffer | null {
  const about = {
    server: server.name,
    server_id: server.id,
    your_discord_id: discordUserId,
    made_at: madeAt.toISOString(),
    not_in_this_file: `What a workflow of the streamer saved when you used a command or a button, and the moderation log of StreamWizard's own server. Email ${CONTACT} to get a copy.`,
  };
  const found = Object.fromEntries([...data].filter(([, rows]) => rows.length > 0).map(([{ key }, rows]) => [key, rows]));
  const file = Buffer.from(JSON.stringify({ about_this_file: about, ...found }, null, 2));
  return file.byteLength > MAX_BYTES ? null : file;
}
