import { DiscordAPIError, RESTJSONErrorCodes, type Guild, type GuildMember } from "discord.js";
import { supabase } from "@repo/supabase";
import { markRoleChanges } from "@repo/supabase/queries/discord/servers/role-marks";
import { atMost } from "@/lib/at-most";
import { whyNotForEverybody, type OpenRoleProblem } from "./open-role";

/** What came of it: "left" is somebody who isn't in the server any more. The others are codes in discord_server_problems. */
export type RoleChange = "done" | "left" | OpenRoleProblem;

const OUTCOMES: Partial<Record<number | string, RoleChange>> = {
  [RESTJSONErrorCodes.UnknownMember]: "left",
  [RESTJSONErrorCodes.UnknownRole]: "role_gone",
  [RESTJSONErrorCodes.MissingPermissions]: "bot_cannot_manage_roles",
};

interface Why {
  /** Shows in the server's audit log. */
  reason: string;
  /** The role the streamer gets while live, from the server's settings. */
  liveRoleId: string | null;
}

/**
 * Discord takes about one role change a second in a server, and discord.js lets
 * the rest wait. They wait here instead, before they are marked: a mark only
 * counts for a few minutes, and a crowd can take longer.
 */
const lines = new WeakMap<Guild, ReturnType<typeof atMost>>();

function inLine<T>(guild: Guild, work: () => Promise<T>): Promise<T> {
  const line = lines.get(guild) ?? atMost(5);
  lines.set(guild, line);
  return line(work);
}

/**
 * Gives a member one role or takes it off, in a streamer's server. The only way
 * the bot changes a role there: first it looks whether the role may be given
 * right now, then it marks the change as our own, so no workflow starts on it,
 * and then it makes it. Throws when it couldn't be checked or marked, or when
 * Discord gave no usable answer.
 */
export const changeRole = (member: GuildMember, roleId: string, change: "give" | "take", why: Why): Promise<RoleChange> =>
  inLine(member.guild, () => checkMarkAndChange(member, roleId, change, why));

async function checkMarkAndChange(member: GuildMember, roleId: string, change: "give" | "take", { reason, liveRoleId }: Why): Promise<RoleChange> {
  const problem = await whyNotForEverybody(member.guild, roleId, liveRoleId);
  if (problem) return problem;
  await markRoleChanges(supabase, { guildId: member.guild.id, discordUserId: member.id, roleIds: [roleId] });
  try {
    await (change === "give" ? member.roles.add(roleId, reason) : member.roles.remove(roleId, reason));
    return "done";
  } catch (error) {
    const outcome = error instanceof DiscordAPIError ? OUTCOMES[error.code] : undefined;
    if (!outcome) throw error;
    return outcome;
  }
}
