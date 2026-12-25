import "server-only";

import { DiscordApi, DiscordForbiddenError, DiscordMemberNotFoundError, DiscordNotFoundError } from "@repo/discord-api";
import { DiscordPermission, hasPermission } from "@repo/discord-api/permissions";
import { isSnowflake } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  type DiscordServer,
  type DiscordServerState,
  getServerBlock,
  getServerOfUser,
  getServerState,
} from "@repo/supabase/queries/discord/servers/servers";
import { TtlCache } from "@repo/ttl-cache";
import type { ServerStop } from "@/lib/discord/stops";
import { env } from "@/lib/env";

export type ServerAccess =
  | ({ status: "active" } & DiscordServerState)
  | { status: "stopped"; why: ServerStop; server: DiscordServer }
  /** Not theirs, or not there. Which of the two is nobody's business. */
  | { status: "not_found" };

type ManagerCheck = "yes" | "no" | "bot_gone";

const MINUTE_MS = 60_000;
const managers = new TtlCache<ManagerCheck>({ ttlMs: MINUTE_MS, maxEntries: 1000 });
const managerKey = (server: DiscordServer) => `${server.guild_id}:${server.added_by_discord_user_id}`;

/** Asks Discord whether the account that added the bot may still manage the server. No answer is an error, never a no. */
async function askManager({ guild_id: guildId, added_by_discord_user_id: discordUserId }: DiscordServer): Promise<ManagerCheck> {
  // That Discord account deleted its StreamWizard account.
  if (!discordUserId) return "no";
  const discord = new DiscordApi({ guildId, botToken: env.DISCORD_BOT_TOKEN });
  try {
    if (hasPermission(await discord.members.getPermissions(discordUserId), DiscordPermission.ManageGuild)) return "yes";
    // Discord counts somebody's roles there, and an owner may do everything without any.
    return (await discord.guilds.getGuild()).owner_id === discordUserId ? "yes" : "no";
  } catch (error) {
    if (error instanceof DiscordMemberNotFoundError) return "no";
    // Both questions need no permission, so a no means that the bot isn't in the server.
    if (error instanceof DiscordNotFoundError || error instanceof DiscordForbiddenError) return "bot_gone";
    throw error;
  }
}

/** For right after the bot was added again: whatever Discord said before that is old. */
export const forgetManagers = (guildId: string): void => managers.deleteWhere((key) => key.startsWith(`${guildId}:`));

/** Staff switching the bot off comes first: then it left because of that, and adding it again doesn't work. */
async function blockedOr(server: DiscordServer, why: ServerStop): Promise<ServerStop> {
  return (await getServerBlock(supabaseAdmin, server.guild_id)) ? "blocked" : why;
}

/**
 * The one place that decides what an account may do with a Discord server:
 * the server is theirs, it may start things, and the Discord account that added
 * the bot still manages it (asked from Discord, at most once a minute). Throws
 * when the database doesn't answer.
 *
 * Actions go through discordServerAction() and pages through
 * requireDiscordServer(), not through this.
 */
export async function checkDiscordServer(userId: string, guildId: string): Promise<ServerAccess> {
  if (!isSnowflake(guildId)) return { status: "not_found" };
  const server = await getServerOfUser(supabaseAdmin, userId, guildId);
  if (!server) return { status: "not_found" };
  const stopped = (why: ServerStop): ServerAccess => ({ status: "stopped", why, server });

  if (server.removed_at) return stopped(await blockedOr(server, "removed"));
  const state = await getServerState(supabaseAdmin, guildId);
  // Between the two reads the bot left, or another account got the server.
  if (!state) return stopped(await blockedOr(server, "removed"));
  if (state.server.user_id !== userId) return { status: "not_found" };
  if (state.state === "ended") return stopped(await blockedOr(state.server, state.server.access_lost_at ? "access_lost" : "no_plan"));

  let manager: ManagerCheck | null;
  try {
    manager = await managers.fetch(managerKey(state.server), () => askManager(state.server));
  } catch (error) {
    reportError(error, "discord.server-access", { guildId });
    return stopped("not_answering");
  }
  if (manager === "bot_gone") return stopped("bot_gone");
  return manager === "yes" ? { status: "active", ...state } : stopped("access_lost");
}
