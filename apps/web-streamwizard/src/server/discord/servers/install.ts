import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { isSnowflake } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { countLimitUsage, getDiscordLimitsForUser, isDiscordLimitError } from "@repo/supabase/queries/discord/servers/limits";
import type { DiscordProblemFeature } from "@repo/supabase/queries/discord/servers/problems";
import { getServer, getServerBlock, getServerState, linkServer, type ServerLink } from "@repo/supabase/queries/discord/servers/servers";
import { DISCORD_BOT_PRODUCT, checkProductAccess } from "@repo/supabase/queries/subscriptions/subscriptions";
import type { Database } from "@repo/supabase/types/supabase";
import { findFeature } from "@/lib/discord/features";
import { permissionsToAsk } from "@/lib/discord/permissions";
import type { DiscordResult } from "@/lib/discord/results";
import { env } from "@/lib/env";
import { DiscordOAuthError, type InstalledGuild, withDiscordToken } from "../oauth/token";
import { finishDiscordVisit, startDiscordVisit, type VisitStart } from "../oauth/visit";
import { forgetManagers } from "./access";
import { discordBot, leaveDiscordServer } from "./bot";
import { deleteDiscordServer } from "./delete-data";

// Adding the bot to a streamer's server, there and back. Discord only shows
// somebody the servers they manage, and only its token answer says which one it
// was: the server in the address on the way back is a hint, good enough to say
// no early and never to change anything.

/** Who is adding the bot, with a client that has their session. */
export interface Installer {
  userId: string;
  supabase: SupabaseClient<Database>;
}

/** What came of it, with the page of theirs that says so. Without a server: the list of their servers. */
export type InstallOutcome = { result: DiscordResult; guildId?: string; tab?: string };

const pageOf = ({ guildId, feature }: VisitStart) => ({ guildId, tab: feature && findFeature(feature)?.tab });

/** The reason this account may not add this server, as far as we can tell without Discord, or null. */
export async function whyNotInstall({ userId, supabase }: Installer, guildId: string | null): Promise<DiscordResult | null> {
  if (!(await checkProductAccess(supabase, DISCORD_BOT_PRODUCT))) return "not_invited";

  const [server, block] = guildId
    ? await Promise.all([getServer(supabaseAdmin, guildId), getServerBlock(supabaseAdmin, guildId)])
    : [null, null];
  // One of the servers that already count.
  const isTheirs = server?.user_id === userId && !server.removed_at;
  if (!isTheirs) {
    const [limits, used] = await Promise.all([
      getDiscordLimitsForUser(supabaseAdmin, userId),
      countLimitUsage(supabaseAdmin, { guildId: "", userId }, "max_servers"),
    ]);
    if (used >= limits.max_servers) return "limit";
  }

  if (guildId === env.DISCORD_GUILD_ID) return "own_server";
  if (block) return "blocked";
  if (server && server.user_id !== userId && !server.removed_at && !server.access_lost_at) return "taken";
  return null;
}

/**
 * The address at Discord that adds the bot. With a server it is for that one
 * only, to add the bot again with every permission it needs there: `features`
 * are the ones in use, for the permissions we don't ask everybody for, and
 * `feature` is the one whose page they come back to.
 */
export function startInstall(
  userId: string,
  { guildId, feature, features = [] }: Partial<VisitStart> & { features?: readonly DiscordProblemFeature[] } = {},
): Promise<string> {
  return startDiscordVisit("install", {
    userId,
    params: {
      permissions: permissionsToAsk(features),
      // For a server, not for somebody's own account.
      integration_type: "0",
      ...(guildId ? { guild_id: guildId, disable_guild_select: "true" } : {}),
    },
    from: guildId ? { guildId, feature } : undefined,
  });
}

/** Gives the server to this account, after what an earlier account left there is deleted. */
async function link(server: ServerLink): Promise<DiscordResult> {
  let answer = await linkServer(supabaseAdmin, server);
  if (answer === "needs_cleanup") {
    await deleteDiscordServer(server.guildId, { onlyIfGone: true });
    answer = await linkServer(supabaseAdmin, server);
  }
  switch (answer) {
    case "linked":
      return "added";
    case "own_other_account":
      return "taken";
    case "blocked":
      return "blocked";
    case "needs_cleanup":
      throw new Error("a server still needs its clean-up right after it");
  }
}

/** Takes the bot out of a server that nobody may use it in. It does the same itself later when this fails. */
async function leaveUnlessActive(guildId: string): Promise<void> {
  try {
    if ((await getServerState(supabaseAdmin, guildId))?.state !== "active") await leaveDiscordServer(guildId);
  } catch (error) {
    reportError(error, "discord.install.leave", { guildId });
  }
}

async function linkInstalled(userId: string, guild: InstalledGuild, me: () => Promise<{ id: string }>): Promise<InstallOutcome> {
  if (guild.id === env.DISCORD_GUILD_ID) return { result: "own_server" };

  let result: DiscordResult;
  try {
    const before = await getServer(supabaseAdmin, guild.id);
    const { id: addedByDiscordUserId } = await me();
    result = await link({ guildId: guild.id, userId, name: guild.name, iconHash: guild.iconHash, addedByDiscordUserId });
    if (result === "added" && before?.user_id === userId && !before.removed_at) result = "updated";
  } catch (error) {
    if (isDiscordLimitError(error)) result = "limit";
    else {
      reportError(error, "discord.install.link", { guildId: guild.id });
      result = error instanceof DiscordOAuthError ? "unreachable" : "failed";
    }
  }

  if (result === "added" || result === "updated") {
    forgetManagers(guild.id);
    // The bot sees the server by itself within a minute. A failure is already reported.
    await discordBot.refreshServer(guild.id);
    return { result, guildId: guild.id };
  }
  await leaveUnlessActive(guild.id);
  return { result };
}

/**
 * The way back from Discord. Everything that can be a no is asked before the
 * code is exchanged: until then the bot isn't in the server. Never throws.
 */
export async function finishInstall(installer: Installer, query: URLSearchParams): Promise<InstallOutcome> {
  let start: Omit<InstallOutcome, "result"> = {};
  try {
    const answer = await finishDiscordVisit("install", query, { userId: installer.userId });
    if (answer.from) start = pageOf(answer.from);
    if (!answer.ok) return { ...start, result: answer.reason };

    const hint = query.get("guild_id");
    const why = await whyNotInstall(installer, isSnowflake(hint) ? hint : null);
    if (why) return { result: why };

    return await withDiscordToken(answer.grant, async ({ guild, me }) => {
      if (!guild) throw new DiscordOAuthError("refused", "Discord didn't say which server the bot was added to");
      const outcome = await linkInstalled(installer.userId, guild, me);
      return outcome.guildId === start.guildId ? { ...start, ...outcome } : outcome;
    });
  } catch (error) {
    reportError(error, "discord.install");
    return { ...start, result: error instanceof DiscordOAuthError ? error.kind : "failed" };
  }
}
