import { PermissionFlagsBits, PermissionsBitField, type Guild } from "discord.js";
import type { RawOverwrite } from "@/lib/voice/overwrites";

/** The names Discord shows, where they differ from the ones in its API. */
const SHOWN_AS: Record<string, string> = {
  Stream: "Video",
  UseVAD: "Use Voice Activity",
  UseEmbeddedActivities: "Use Activities",
  ManageGuild: "Manage Server",
  ModerateMembers: "Timeout Members",
};

const namesOf = (bits: bigint): string[] =>
  new PermissionsBitField(bits).toArray().map((name) => SHOWN_AS[name] ?? name.replace(/([a-z])([A-Z])/g, "$1 $2"));

/** What the bot may put on a channel: Discord refuses a whole channel over one permission the bot doesn't have in the server. */
function settable(guild: Guild): bigint {
  const permissions = guild.members.me?.permissions;
  // Can't tell: then Discord's own answer decides.
  if (!permissions || permissions.has(PermissionFlagsBits.Administrator)) return PermissionsBitField.All;
  // Only an administrator may set this one on a channel.
  return permissions.bitfield & ~PermissionFlagsBits.ManageRoles;
}

/** A category's rules without the ones the bot can't set, and the names of those. */
export function holdable(overwrites: readonly RawOverwrite[], guild: Guild): { overwrites: RawOverwrite[]; leftOut: string[] } {
  const may = settable(guild);
  let dropped = 0n;
  const kept = overwrites.map((overwrite) => {
    dropped |= (overwrite.allow | overwrite.deny) & ~may;
    return { ...overwrite, allow: overwrite.allow & may, deny: overwrite.deny & may };
  });
  return { overwrites: kept, leftOut: namesOf(dropped) };
}
