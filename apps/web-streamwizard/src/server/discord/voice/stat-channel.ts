import "server-only";

import { DiscordApiError, getDiscordChannelMemberPermissions } from "@repo/discord-api";
import { DiscordPermission, hasPermission } from "@repo/discord-api/permissions";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { ActionError } from "@/lib/action-error";
import { env } from "@/lib/env";
import { checkChannel } from "@/server/discord/servers/checked-ids";

const NEEDED = [
  [DiscordPermission.ViewChannel, "View Channel"],
  [DiscordPermission.Connect, "Connect"],
  [DiscordPermission.ManageChannels, "Manage Channels"],
] as const;
const inWords = new Intl.ListFormat("en");

/** A voice channel of this server that the bot can rename. Throws an ActionError with what is missing. */
export async function checkStatChannel(server: DiscordServer, channelId: string): Promise<void> {
  const { name } = await checkChannel(server, channelId, ["voice"]);
  const missing = (names: readonly string[]) =>
    new ActionError(`The bot can't rename ${name} yet. In Discord, give it ${inWords.format(names)} in that channel, then save again.`);

  let allowed: string;
  try {
    // Discord gives a bot the id of its app.
    allowed = await getDiscordChannelMemberPermissions(channelId, env.DISCORD_CLIENT_ID);
  } catch (error) {
    if (!(error instanceof DiscordApiError)) throw error;
    // Discord only answers for a voice channel the bot can see and join.
    if (error.kind === "not_allowed") throw missing(["View Channel", "Connect"]);
    if (error.kind === "gone") throw new ActionError("That channel was just deleted. Pick another one.");
    throw new ActionError("Discord didn't answer, so we couldn't check that channel. Nothing is saved. Try again in a minute.");
  }
  const lacking = NEEDED.filter(([permission]) => !hasPermission(allowed, permission)).map(([, label]) => label);
  if (lacking.length > 0) throw missing(lacking);
}
