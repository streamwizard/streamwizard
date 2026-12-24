import { Hono, type Context } from "hono";
import { Status, type Client } from "discord.js";
import { SERVERS_PATH, VIEWERS_PATH } from "@repo/discord-bot-client/contract";
import type { ServiceAuth } from "@repo/service-token";
import { reportError } from "@repo/sentry";
import { commit } from "@repo/sentry/commit";
import { serviceTokenAuth } from "./middleware/service-auth";
import { resolveOwnGuild } from "./middleware/guild";
import { announcementRoutes } from "./routes/announcements";
import { builtMessageRoutes } from "./routes/built-messages";
import { cacheRoutes } from "./routes/cache";
import { channelRoutes } from "./routes/channels";
import { roleRoutes } from "./routes/roles";
import { serverRoutes } from "./routes/servers";
import { ticketRoutes } from "./routes/tickets";
import { viewerRoutes } from "./routes/viewers";
import { welcomeRoutes } from "./routes/welcome";
import type { AppEnv } from "./types";

// Internal API for our dashboards. They write settings to the DB themselves and
// call here afterwards so the bot drops stale caches, runs side effects
// (verified-role migration, closing voice sessions) and performs actions that
// need the gateway client (ticket panel, test welcome, publishing built
// messages, creating channels).
//
//   /internal/guilds/:guildId   StreamWizard's own server, for our staff. Scope
//                               `discord-guilds`, which only web-admin may sign.
//                               A new feature gets a file in routes/ and a line here
//   /internal/servers/:guildId  streamers' servers. Scope `discord-servers`. A
//                               feature lists its routes in its BotFeature
//   /internal/viewers           people who linked their account. Scope `discord-viewers`
//
// Without service keys only /health is served: the container healthcheck needs
// it whether or not the rest is configured. The old secret opens the routes of
// our own server and nothing else.
export interface InternalAuthConfig {
  /** Verifies service tokens addressed to discord-bot (DISCORD_BOT_SERVICE_JWKS). */
  auth: ServiceAuth;
  /** DISCORD_BOT_INTERNAL_SECRET, accepted for our own server until web-admin has moved over (SW-494). */
  legacySecret?: string;
}

/** isReady() only says that the bot was connected once; a connection that
 * drops later only shows on its shard. */
function isConnected(client: Client): boolean {
  return client.isReady() && client.ws.shards.every((shard) => shard.status === Status.Ready);
}

export function createInternalApp(client: Client, { auth, legacySecret }: InternalAuthConfig) {
  const app = new Hono<AppEnv>();

  const crash = (error: unknown, c: Context) => {
    reportError(error, "discord-bot internal-http", { path: c.req.path });
    return c.json({ error: "Internal error" }, 500);
  };
  app.onError(crash);
  // Hono only gives onError real Errors, and the database client throws plain objects.
  app.use("*", async (c, next) => {
    try {
      await next();
    } catch (error) {
      return crash(error, c);
    }
  });

  // Liveness: answers as long as the process runs. `ready` is the gateway
  // state, read by the alert engine (rule probe.discord_disconnected). A
  // Discord outage must not make the healthcheck fail, or Swarm would restart
  // the bot in a loop.
  app.get("/health", (c) => c.json({ ok: true, commit, ready: isConnected(client) }));

  if (auth.configured("discord-guilds") || legacySecret) {
    const guilds = new Hono<AppEnv>();
    guilds.use("*", serviceTokenAuth({ scope: "discord-guilds", auth, legacySecret }));
    guilds.use("/:guildId/*", resolveOwnGuild(client));

    guilds.route("/:guildId", cacheRoutes);
    guilds.route("/:guildId", roleRoutes);
    guilds.route("/:guildId", ticketRoutes);
    guilds.route("/:guildId", welcomeRoutes);
    guilds.route("/:guildId", builtMessageRoutes);
    guilds.route("/:guildId", channelRoutes);
    guilds.route("/:guildId", announcementRoutes);

    app.route("/internal/guilds", guilds);
  }
  if (auth.configured("discord-servers")) app.route(SERVERS_PATH, serverRoutes(client, auth));
  if (auth.configured("discord-viewers")) app.route(VIEWERS_PATH, viewerRoutes(client, auth));

  return app;
}
