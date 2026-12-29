import "server-only";

import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { after } from "next/server";
import { discordBot } from "./bot";

/**
 * Tells the bot that something changed for this account's servers, once the
 * answer is sent. The change is saved already and the bot looks by itself every
 * minute, so nothing waits for this or fails on it.
 */
export function refreshServersOf(userId: string, area: string, isChanged: (guildId: string) => boolean = () => true): void {
  after(async () => {
    try {
      const servers = (await listActiveServers(supabaseAdmin, { userId })).map(({ server }) => server.guild_id);
      await Promise.all(servers.filter(isChanged).map((id) => discordBot.refreshServer(id)));
    } catch (error) {
      reportError(error, area, { userId });
    }
  });
}
