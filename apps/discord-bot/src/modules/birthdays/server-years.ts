import type { Guild } from "discord.js";
import { breakMentions } from "@repo/discord-api/mentions";
import { type BuiltMessage, createMessage } from "@repo/discord-message";
import { escapeMarkdown } from "@repo/discord-message/text";
import { DISCORD_BLURPLE } from "@/lib/branding";
import { memberPages } from "@/modules/members/member-list";
import { dayInZone, yearsToday } from "./dates";

// Who has been in the server for a whole number of years today. Discord knows
// since when somebody is in it, so this is looked up in the morning and nothing
// about it is saved.

/** A big server that was busy once has a lot of them on the same day. */
const NAMES = 10;

export interface ServerYears {
  name: string;
  years: number;
}

/** Longest first. Throws when Discord doesn't give the whole member list. */
export async function findServerYears(guild: Guild, today: string, timeZone: string): Promise<ServerYears[]> {
  const dayOf = dayInZone(timeZone);
  const found: ServerYears[] = [];
  for await (const page of memberPages(guild)) {
    for (const { user, nick, joined_at: joinedAt, pending } of page) {
      if (user.bot || pending || !joinedAt) continue;
      const years = yearsToday(dayOf(new Date(joinedAt)), today);
      if (years !== null) found.push({ name: nick ?? user.global_name ?? user.username, years });
    }
  }
  return found.sort((a, b) => b.years - a.years || a.name.localeCompare(b.name));
}

/** Names and no mentions: it pings nobody. */
export function serverYearsMessage(found: readonly ServerYears[]): BuiltMessage {
  const lines = found.slice(0, NAMES).map(({ name, years }) => `• **${breakMentions(escapeMarkdown(name))}**: ${years} ${years === 1 ? "year" : "years"} in this server`);
  const others = found.length - lines.length;
  if (others > 0) lines.push(`And ${others.toLocaleString("en-US")} ${others === 1 ? "other" : "others"}.`);
  return createMessage([{ type: "embed", title: "Server birthdays", description: lines.join("\n"), color: DISCORD_BLURPLE, fields: [], footer: "" }]);
}
