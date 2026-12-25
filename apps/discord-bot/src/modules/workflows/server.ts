import type { Guild } from "discord.js";
import { client } from "@/lib/discord-client";
import type { ServerAccess } from "@/modules/servers/access";
import { workflowIntake } from "./intake";

/** A server whose streamer can have workflows start on what happens there. */
export interface WorkflowServer {
  guild: Guild;
  /** The streamer's account. */
  userId: string;
  /** Their Twitch channel, which the Twitch steps of a workflow work on. */
  broadcasterId: string;
  /** How many slash commands their plan allows, over all their servers. */
  maxCommands: number;
}

/**
 * The server when workflows run there, with what getServerAccess() or
 * readServerAccess() says about it. Null for our own server, nobody's, one
 * without a plan, and everywhere while the bot has no queue.
 */
export function workflowServer(guildId: string, access: ServerAccess | null): WorkflowServer | null {
  const guild = client.guilds.cache.get(guildId);
  if (!workflowIntake || !guild || access?.kind !== "active") return null;
  const { server, broadcasterId, limits } = access.server;
  return broadcasterId === null ? null : { guild, userId: server.user_id, broadcasterId, maxCommands: limits.max_commands };
}
