import type { Guild, GuildMember } from "discord.js";
import { findMember } from "@/lib/find-member";

/** Who of these is in the server. Throws when Discord doesn't say: that isn't the same as gone. */
export async function findPresent(guild: Guild, discordUserIds: readonly string[]): Promise<{ here: GuildMember[]; gone: string[] }> {
  const here: GuildMember[] = [];
  const gone: string[] = [];
  for (const id of discordUserIds) {
    const member = await findMember(guild, id);
    if (member) here.push(member);
    else gone.push(id);
  }
  return { here, gone };
}
