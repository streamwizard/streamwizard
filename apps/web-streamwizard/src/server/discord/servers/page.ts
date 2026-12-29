import "server-only";

import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { getPageAuthContext } from "@/lib/auth";
import { discordServerPath } from "@/lib/discord/pages";
import { checkDiscordServer, type ServerAccess } from "./access";

/** A server whose settings may be changed, with its settings and limits. */
export type ActiveServer = Extract<ServerAccess, { status: "active" }>;

/**
 * A server of the signed-in account, whatever its state, for the layout, the
 * overview and the danger zone. One that isn't theirs is a 404, like one that doesn't exist. Asked
 * once per request.
 */
export const getOwnDiscordServer = cache(async (guildId: string): Promise<Exclude<ServerAccess, { status: "not_found" }>> => {
  const { user } = await getPageAuthContext();
  const access = await checkDiscordServer(user.id, guildId);
  if (access.status === "not_found") notFound();
  return access;
});

/**
 * For every page about one server that changes something: the server, its
 * settings and its limits. When nothing may be changed there it goes to the
 * overview, which says why. Call it in the page itself: a layout isn't asked
 * again when somebody goes from one tab to the next.
 */
export async function requireDiscordServer(guildId: string): Promise<ActiveServer> {
  const access = await getOwnDiscordServer(guildId);
  if (access.status !== "active") redirect(discordServerPath(guildId));
  return access;
}
