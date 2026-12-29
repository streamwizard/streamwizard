import type { RESTPostAPIApplicationCommandsJSONBody } from "discord.js";
import { type Command, commandsFromRows } from "@repo/commands/schema";
import { slashCommands, toSlashCommand } from "@repo/commands/slash";
import { supabase } from "@repo/supabase";
import { listChatCommands } from "@repo/supabase/queries/commands/chat-commands";
import type { DiscordServerState } from "@repo/supabase/queries/discord/servers/servers";
import { TtlCache } from "@repo/ttl-cache";
import { env } from "@/lib/env";
import { getServerAccess } from "@/modules/servers/access";
import { roomBesideWorkflows } from "@/modules/workflows/commands";

// The commands a streamer made for Twitch chat and Discord together
// (@repo/commands), as their servers have them.

/** A server whose streamer can have commands. */
export interface CommandServer {
  guildId: string;
  userId: string;
  broadcasterId: string;
  commands: readonly Command[];
}

const hasTwitch = Boolean(env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET && env.TOKEN_ENCRYPTION_KEY);

/** By account. A save in the dashboard drops them, and a change from chat (`!cmd`) is here within a minute. */
const byAccount = new TtlCache<Command[]>({ ttlMs: 60_000 });

export const forgetCommands = (): void => byAccount.clear();

async function activeServer(guildId: string): Promise<DiscordServerState | null> {
  if (!hasTwitch) return null;
  const access = await getServerAccess(guildId);
  return access.kind === "active" ? access.server : null;
}

/** A server with its commands, or null when there can't be any. Throws when that can't be read. */
export async function commandServer(guildId: string): Promise<CommandServer | null> {
  const active = await activeServer(guildId);
  if (!active || active.broadcasterId === null) return null;
  const userId = active.server.user_id;
  const commands = (await byAccount.fetch(userId, async () => commandsFromRows(await listChatCommands(supabase, userId)))) ?? [];
  return { guildId, userId, broadcasterId: active.broadcasterId, commands };
}

async function withSlash(guildId: string): Promise<{ server: CommandServer; shown: Command[] } | null> {
  const server = await commandServer(guildId);
  const active = server && (await activeServer(guildId));
  if (!server || !active || server.commands.length === 0) return null;
  const { shown } = slashCommands(server.commands, await roomBesideWorkflows(guildId, active.limits.max_commands));
  return { server, shown };
}

/** The slash commands of a server, next to those of its workflows. Throws when they can't be read: an empty list takes them out of the server. */
export const slashCommandsOf = async (guildId: string): Promise<RESTPostAPIApplicationCommandsJSONBody[]> =>
  ((await withSlash(guildId))?.shown ?? []).map(toSlashCommand);

/** The command behind a slash command, and the server with only the commands that have one. Null when a workflow or nobody has that name. */
export async function findSlashCommand(guildId: string, name: string): Promise<{ server: CommandServer; command: Command } | null> {
  const found = await withSlash(guildId);
  const command = found?.shown.find(({ names }) => names[0] === name);
  return found && command ? { server: { ...found.server, commands: found.shown }, command } : null;
}
