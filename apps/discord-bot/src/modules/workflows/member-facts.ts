import { SnowflakeUtil, type APIGuildMember, type APIUser, type Guild, type GuildMember } from "discord.js";
import type { DiscordMember } from "@repo/workflows/events/discord-types";
import { nameOf } from "./names";

// Who a workflow is about, for every event from a server. Discord doesn't
// always tell everything, and what it left out is left out here too: a workflow
// that asks for a role must not hear "no" from a bot that doesn't know.

type SentMember = Pick<APIGuildMember, "user" | "nick" | "roles"> & Partial<Pick<APIGuildMember, "joined_at" | "premium_since">>;

/** The id of an account holds when it was made. */
const madeAt = (userId: string): string => new Date(SnowflakeUtil.timestampFrom(userId)).toISOString();

/** Without the role everybody has, and without one that was deleted a moment ago. */
const namesOf = (guild: Guild, roleIds: readonly string[]) =>
  roleIds.flatMap((id) => {
    const role = id === guild.id ? undefined : guild.roles.cache.get(id);
    return role ? [{ id, name: role.name }] : [];
  });

/** A member as Discord sends them. */
export const sentMember = (guild: Guild, member: SentMember): DiscordMember => ({
  id: member.user.id,
  name: nameOf(member),
  roles: namesOf(guild, member.roles),
  ...(member.joined_at && { joinedAt: new Date(member.joined_at).toISOString() }),
  accountCreatedAt: madeAt(member.user.id),
  ...(member.premium_since !== undefined && { isBoosting: member.premium_since !== null }),
});

/** Somebody who left before the bot came across them: only their account is known. */
export const goneMember = (user: APIUser): DiscordMember => ({ id: user.id, name: nameOf({ user, nick: null }), accountCreatedAt: madeAt(user.id) });

/** A member as discord.js keeps them. */
export const knownMember = (member: GuildMember): DiscordMember => ({
  id: member.id,
  name: member.displayName,
  accountCreatedAt: madeAt(member.id),
  // discord.js then has an empty list of roles for them, which isn't true.
  ...(!member.partial && {
    roles: namesOf(member.guild, [...member.roles.cache.keys()]),
    ...(member.joinedAt && { joinedAt: member.joinedAt.toISOString() }),
    isBoosting: member.premiumSinceTimestamp !== null,
  }),
});
