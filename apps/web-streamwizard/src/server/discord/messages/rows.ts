import "server-only";

import { revalidatePath } from "next/cache";
import { parseBuiltMessage } from "@repo/discord-message";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { type DiscordBuiltMessage, getBuiltMessage } from "@repo/supabase/queries/discord/built-messages";
import { ActionError } from "@/lib/action-error";
import { roleButtons } from "@/lib/discord/messages/design";
import { discordServerPath } from "@/lib/discord/pages";
import { discordBot } from "@/server/discord/servers/bot";

export const MESSAGE_GONE = "That message was deleted. Go back to your list to see the ones that are left.";

/** The message, always looked up together with its server. */
export async function getMessage(guildId: string, id: string): Promise<DiscordBuiltMessage> {
  const row = await getBuiltMessage(supabaseAdmin, guildId, id);
  if (!row) throw new ActionError(MESSAGE_GONE);
  return row;
}

/** Every page of the server: the rules are on their own page and on the overview too. */
export function revalidateMessages(guildId: string): void {
  revalidatePath(discordServerPath(guildId), "layout");
}

/** The bot keeps which role buttons there are, and looks if it can give their roles. Without this it does both a little later. */
export async function tellAboutRoles(guildId: string, ...designs: unknown[]): Promise<void> {
  if (designs.some((design) => roleButtons(parseBuiltMessage(design)).length > 0)) await discordBot.refreshServer(guildId);
}
