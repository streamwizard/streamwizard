import type { MiddlewareHandler } from "hono";
import type { Client } from "discord.js";
import { supabase } from "@repo/supabase";
import { getServer } from "@repo/supabase/queries/discord/servers/servers";
import { getServerAccess, isOwnServer } from "@/modules/servers/access";
import { BotRefusalError, NOT_IN_SERVER, refuse } from "../server-route";
import type { AppEnv, StreamerEnv } from "../types";

const NOT_READY = { error: "Bot is not connected to Discord yet" };

/** For a route that needs the bot connected, but no server. */
export function connectedOnly(client: Client): MiddlewareHandler {
  return async (c, next) => {
    if (!client.isReady()) return c.json(NOT_READY, 503);
    await next();
  };
}

/** Resolves `:guildId` to StreamWizard's own server and stores it as `c.get("guild")`. Staff's routes are for no other server. */
export function resolveOwnGuild(client: Client): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!client.isReady()) return c.json(NOT_READY, 503);
    const guildId = c.req.param("guildId") ?? "";
    const guild = (await isOwnServer(guildId)) ? client.guilds.cache.get(guildId) : undefined;
    if (!guild) return c.json({ error: "Bot isn't in that server" }, 404);
    c.set("guild", guild);
    await next();
  };
}

/**
 * Lets a request through when a streamer added the bot to `:guildId`, also when
 * it left since. StreamWizard's own server has its own routes and is refused.
 */
export function streamerServerOnly(client: Client): MiddlewareHandler<StreamerEnv> {
  return async (c, next) => {
    if (!client.isReady()) return c.json(NOT_READY, 503);
    const guildId = c.req.param("guildId") ?? "";
    if ((await getServerAccess(guildId)).kind === "own" || (await getServer(supabase, guildId)) === null) {
      const { status, body } = refuse(new BotRefusalError("not_in_server", NOT_IN_SERVER));
      return c.json(body, status);
    }
    c.set("client", client);
    await next();
  };
}
