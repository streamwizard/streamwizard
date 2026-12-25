import { DiscordApi, DiscordMemberNotFoundError } from "@repo/discord-api";
import { discordGiveRole, discordRemoveRole } from "@repo/workflows/catalog/discord-members";
import { defineDiscordHandler } from "./failures";
import { memberName, memberOf, NOT_LINKED, pickedPerson } from "./person";
import { ownRole } from "./servers";
import { AUDIT_LOG_REASON } from "./services";

const NEEDS = "Manage Roles in your Discord server";
const NOT_HERE = "They aren't in your Discord server.";
const NOBODY = "There was nobody to change a role for.";

const days = (count: number) => `${count} ${count === 1 ? "day" : "days"}`;

/**
 * Asks for the role; a job in rest-api puts it on, within about 20 seconds.
 * That one keeps every role we gave: why, until when, and what to do when
 * somebody leaves and comes back.
 */
export const giveRoleHandler = defineDiscordHandler(discordGiveRole, { what: "giving the role", needs: NEEDS }, async ({ config, scope, ctx, discord }) => {
  const { server, role } = await ownRole(discord, ctx.userId, config.roleId);
  const person = await pickedPerson(discord, ctx, config, scope, server.id);
  if (!person) return { skip: NOBODY };
  // The same on every try of this step, so the role is asked for once.
  const request = { guildId: server.id, runId: ctx.runId, stepId: String(ctx.seq - ctx.tries), roleId: role.id, days: config.days || null };

  // Somebody who linked and left since reads the same as somebody who never linked.
  const member = person.discordUserId ? await memberOf(server.id, person.discordUserId) : null;
  const linked = config.personFrom === "twitch" ? { linked: member !== null } : undefined;
  if (!person.discordUserId || !member) {
    if (config.personFrom === "discord") return { skip: NOT_HERE };
    if (config.notLinked === "skip" || !person.twitchUserId) return { skip: NOT_LINKED };
    const waitDays = Number(config.notLinked);
    await discord.requestRole({ ...request, person: { twitchUserId: person.twitchUserId, waitDays } });
    return { ok: true, message: `${NOT_LINKED} They get ${role.name} if that changes within ${days(waitDays)}`, outputs: linked };
  }

  await discord.requestRole({ ...request, person: { discordUserId: person.discordUserId } });
  const until = config.days > 0 ? `, for ${days(config.days)}` : "";
  return { ok: true, message: `${memberName(member)} gets ${role.name} within about 20 seconds${until}`, outputs: linked };
});

export const removeRoleHandler = defineDiscordHandler(discordRemoveRole, { what: "taking off the role", needs: NEEDS }, async ({ config, scope, ctx, discord }) => {
  const { server, role } = await ownRole(discord, ctx.userId, config.roleId);
  const person = await pickedPerson(discord, ctx, config, scope, server.id);
  if (!person) return { skip: NOBODY };

  const notHere = { skip: config.personFrom === "twitch" ? NOT_LINKED : NOT_HERE };
  // First what we promised, or our own job would put the role back on.
  const ended = await discord.endRoleGrants({
    guildId: server.id,
    roleId: role.id,
    ...(person.discordUserId ? { discordUserId: person.discordUserId } : {}),
    ...(person.twitchUserId ? { twitchUserId: person.twitchUserId } : {}),
  });
  const { discordUserId } = person;
  if (!discordUserId) return ended > 0 ? { ok: true, message: `They don't get ${role.name} any more when they connect their accounts` } : { skip: NOT_LINKED };

  const member = await memberOf(server.id, discordUserId);
  if (!member) return notHere;
  if (!member.roles.includes(role.id)) {
    return ended > 0 ? { ok: true, message: `${memberName(member)} doesn't get ${role.name} any more` } : { skip: `${memberName(member)} doesn't have ${role.name}.` };
  }
  // Marked before the change, so it doesn't start "Someone loses a role".
  await discord.markRoleChanges({ guildId: server.id, discordUserId, roleIds: [role.id] });
  try {
    await new DiscordApi({ guildId: server.id }).members.removeRole(discordUserId, role.id, AUDIT_LOG_REASON);
  } catch (error) {
    if (error instanceof DiscordMemberNotFoundError) return notHere;
    throw error;
  }
  return { ok: true, message: `Took ${role.name} off ${memberName(member)}` };
});
