import "server-only";

import { revalidatePath } from "next/cache";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { type DiscordBuiltMessage, getBuiltMessage } from "@repo/supabase/queries/discord/built-messages";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/tabs";

export const MESSAGE_GONE = "That message was deleted. Go back to your list to see the ones that are left.";

/** The message, always looked up together with its server. */
export async function getMessage(guildId: string, id: string): Promise<DiscordBuiltMessage> {
  const row = await getBuiltMessage(supabaseAdmin, guildId, id);
  if (!row) throw new ActionError(MESSAGE_GONE);
  return row;
}

/** The list and the page of every message in it. */
export function revalidateMessages(guildId: string): void {
  revalidatePath(discordServerPath(guildId, "messages"), "layout");
}
