import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { supabase } from "@repo/supabase";
import { markServerRemoved } from "@repo/supabase/queries/discord/servers/servers";
import { anyStateRoute, type ServerRoute } from "@/http/server-route";
import { leaveServer } from "./lifecycle/leave-server";
import { dropServerCaches, forgetServer, syncServer } from "./sync-server";

/** What the dashboard can ask about a server itself. A feature lists its own routes in its BotFeature. */
export const SERVER_BASE_ROUTES: readonly ServerRoute[] = [
  anyStateRoute(SERVER_ROUTES.refresh, async ({ client, guildId, body }) => {
    dropServerCaches(guildId);
    const guild = client.guilds.cache.get(guildId);
    // After the answer: nobody waits for a first pass.
    if (guild) void syncServer(guild, body.switchedOn);
    return { ok: true };
  }),

  anyStateRoute(SERVER_ROUTES.leave, async ({ guildId }) => {
    await leaveServer(guildId);
    // Discord tells the bot too, but not about a server it was already out of.
    await markServerRemoved(supabase, guildId);
    forgetServer(guildId);
    return { ok: true };
  }),
];
