import {
  DiscordApi,
  type DiscordChannel,
  DiscordForbiddenError,
  type DiscordRole,
  DiscordUnknownChannelError,
  getDiscordChannel,
  readServerRoles,
} from "@repo/discord-api";
import { type RoleRefusal, whyRoleNotAllowed } from "@repo/discord-api/role-rules";
import { isSnowflake } from "@repo/schemas/ids";
import { z } from "zod";
import { StepError } from "../types";
import type { DiscordServices, StreamerServer } from "./services";

/**
 * The one place that decides whether a server, channel or role is the
 * streamer's. Our bot is in many servers and its token works in all of them,
 * while a workflow holds whatever ids its maker put in. So nothing here
 * believes the workflow: the streamer's own servers come from our database,
 * and Discord says at this very moment which server the id is in. Every step
 * takes its server, channel and role from here.
 */

/** The servers the streamer's workflows may do things in now. At least one: without any the step ends here. */
async function ownServers(discord: Pick<DiscordServices, "servers">, userId: string): Promise<StreamerServer[]> {
  const servers = await discord.servers(userId);
  if (servers.length === 0) {
    throw new StepError("The StreamWizard bot isn't active in a Discord server of yours. Check it on your Discord page.", false);
  }
  return servers;
}

/**
 * The server a step without a channel or role is for: the picked one, else the
 * one the event came from, else the only one there is.
 */
export async function ownServer(discord: Pick<DiscordServices, "servers">, userId: string, { picked, eventServerId }: { picked: string; eventServerId: string | null }): Promise<StreamerServer> {
  const servers = await ownServers(discord, userId);
  if (picked) {
    const server = servers.find(({ id }) => id === picked);
    if (!server) throw new StepError("That isn't one of your Discord servers, or the StreamWizard bot isn't active there. Pick another one in this step.", false);
    return server;
  }
  const server = servers.find(({ id }) => id === eventServerId) ?? (servers.length === 1 ? servers[0] : undefined);
  if (!server) throw new StepError("You have more than one Discord server. Pick one in this step.", false);
  return server;
}

/** Every channel in a server says which one. A direct message doesn't. */
const InServerSchema = z.object({ guild_id: z.string() });

/** A channel or thread in one of the streamer's servers. */
export async function ownChannel(discord: Pick<DiscordServices, "servers">, userId: string, channelId: string): Promise<{ server: StreamerServer; channel: DiscordChannel }> {
  const servers = await ownServers(discord, userId);
  if (!isSnowflake(channelId)) throw new StepError("There was no Discord channel to use. Pick one in this step.", false);
  let channel: DiscordChannel;
  try {
    channel = await getDiscordChannel(channelId);
  } catch (error) {
    if (error instanceof DiscordUnknownChannelError) {
      throw new StepError("That Discord channel doesn't exist anymore. Pick another one in this step.", false, { cause: error });
    }
    if (error instanceof DiscordForbiddenError) {
      throw new StepError("The StreamWizard bot can't see that Discord channel. Give it View Channel there, or pick another one.", false, { cause: error });
    }
    throw error;
  }
  const place = InServerSchema.safeParse(channel);
  const server = servers.find(({ id }) => place.success && id === place.data.guild_id);
  if (!server) throw new StepError("That channel isn't in one of your Discord servers. Pick another one in this step.", false);
  return { server, channel };
}

/**
 * A message this workflow sent itself, with the channel it is in. Null for any
 * other id: one that another workflow sent, or that is gone, reads the same.
 */
export async function ownMessage(discord: Pick<DiscordServices, "servers" | "findMessage">, { userId, workflowId }: { userId: string; workflowId: string }, messageId: string): Promise<{ server: StreamerServer; channelId: string; messageId: string } | null> {
  if (!isSnowflake(messageId)) return null;
  const message = await discord.findMessage({ userId, workflowId, messageId });
  if (!message) return null;
  const server = (await ownServers(discord, userId)).find(({ id }) => id === message.guild_id);
  if (!server) throw new StepError("That message is in a Discord server where the StreamWizard bot isn't active for you anymore.", false);
  return { server, channelId: message.channel_id, messageId: message.message_id };
}

const ROLE_REFUSALS: Record<RoleRefusal, string> = {
  missing: "That role isn't in your Discord server, or it was deleted. Pick another one in this step.",
  everyone: "Everybody in your server has @everyone already. Pick another role in this step.",
  managed: "Discord gives and takes that role itself, for a bot, boosting or another app. Pick another one in this step.",
  reserved: "That role opens tickets, voice channels or commands of the bot, so a workflow can't change who has it.",
  powerful: "That role can moderate or manage your server, so a workflow can't change who has it. Pick one without those permissions.",
  bot_unknown: "We couldn't check what the StreamWizard bot may do in your Discord server.",
  bot_no_manage_roles: "The StreamWizard bot needs Manage Roles in your Discord server.",
  bot_too_low: "That role is above the StreamWizard bot's own role. In Discord, open Server settings › Roles and drag the bot's role above it.",
  actor_no_manage_roles: "The Discord account that added the bot may not manage roles in your server, so the bot doesn't either.",
  actor_too_low: "That role is above the highest one of the Discord account that added the bot, so the bot leaves it alone.",
};

/** Which of the streamer's servers has the role. One that didn't answer only counts when no other has it. */
async function serverWithRole(servers: StreamerServer[], roleId: string): Promise<StreamerServer> {
  const [only] = servers;
  if (servers.length === 1 && only) return only;
  const answers = await Promise.allSettled(servers.map(async (server) => ({ server, roles: await new DiscordApi({ guildId: server.id }).guilds.listRoles() })));
  for (const answer of answers) {
    if (answer.status === "fulfilled" && answer.value.roles.some(({ id }) => id === roleId)) return answer.value.server;
  }
  const unanswered = answers.find((answer) => answer.status === "rejected");
  if (unanswered) throw unanswered.reason;
  throw new StepError(ROLE_REFUSALS.missing, false);
}

/** A role in one of the streamer's servers that a workflow may give and take, as things are in Discord now. */
export async function ownRole(discord: Pick<DiscordServices, "servers" | "reservedRoleIds">, userId: string, roleId: string): Promise<{ server: StreamerServer; role: DiscordRole }> {
  const servers = await ownServers(discord, userId);
  if (!isSnowflake(roleId)) throw new StepError("There was no Discord role to use. Pick one in this step.", false);
  const server = await serverWithRole(servers, roleId);
  const [{ roles, bot, actor }, reservedRoleIds] = await Promise.all([
    readServerRoles({ guildId: server.id, actorUserId: server.addedBy }),
    discord.reservedRoleIds(server.id),
  ]);
  const role = roles.find(({ id }) => id === roleId);
  if (!role) throw new StepError(ROLE_REFUSALS.missing, false);
  if (!actor) throw new StepError("The Discord account that added the bot isn't in that server anymore. Add the bot again on your Discord page.", false);
  const refusal = whyRoleNotAllowed({ role, guildId: server.id, bot, reservedRoleIds, actor });
  if (refusal) throw new StepError(ROLE_REFUSALS[refusal], refusal === "bot_unknown");
  return { server, role };
}
