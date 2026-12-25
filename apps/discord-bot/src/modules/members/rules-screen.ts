import type { APIGuildMember, Guild } from "discord.js";

// Who still has to accept a server's rules. Discord says it with every change
// to a member, and discord.js remembers what it was before, but only of members
// it came across since the bot started. Of the others the server's member list
// tells it, which is read after each start anyway.

const waiting = new WeakMap<Guild, Set<string>>();

/** Takes in a part of the member list. */
export function noteWhoWaits(guild: Guild, page: readonly APIGuildMember[]): void {
  const ids = waiting.get(guild) ?? new Set<string>();
  for (const { user, pending } of page) {
    if (pending) ids.add(user.id);
    else ids.delete(user.id);
  }
  waiting.set(guild, ids);
}

/** Whether this member was waiting on the list. Asked once: from their first change on, discord.js knows it. */
export const wasWaiting = (guild: Guild, discordUserId: string): boolean => waiting.get(guild)?.delete(discordUserId) ?? false;
