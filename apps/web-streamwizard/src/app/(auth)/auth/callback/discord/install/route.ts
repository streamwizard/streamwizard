import { NextResponse } from "next/server";
import { tryAuthContext } from "@/lib/auth";
import { DISCORD_HOME, discordServerPath } from "@/lib/discord/pages";
import { env } from "@/lib/env";
import { finishInstall } from "@/server/discord/servers/install";

/**
 * Where Discord sends a streamer after adding the bot. Every outcome is a page
 * with a sentence: the server, or the list of servers with what went wrong.
 */
export async function GET(request: Request) {
  const { origin, searchParams } = new URL(request.url);
  // Behind the proxy the request has an internal address.
  const site = env.NODE_ENV === "development" ? origin : (env.NEXT_PUBLIC_BASE_URL ?? origin);
  const goTo = (path: string) => NextResponse.redirect(new URL(path, site));

  const auth = await tryAuthContext();
  if (!auth) return goTo(`/login?next=${encodeURIComponent(`${DISCORD_HOME}?result=expired`)}`);

  const { result, guildId, page } = await finishInstall({ userId: auth.user.id, supabase: auth.supabase }, searchParams);
  return goTo(`${guildId ? discordServerPath(guildId, page) : DISCORD_HOME}?result=${result}`);
}
