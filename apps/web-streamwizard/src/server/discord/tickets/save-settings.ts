import "server-only";

import { revalidatePath } from "next/cache";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { setTicketMessages, upsertTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { discordServerPath } from "@/lib/discord/pages";
import { discordBot } from "@/server/discord/servers/bot";

/** The staff role and the place are about tickets as a whole. */
const WHOLE_SERVER = "";

interface TicketSave {
  /** The role or the place changed, so what went wrong with the old one is forgotten. What is still wrong, the bot says again. */
  startOver?: boolean;
  /** The texts of this form, from toStoredTexts(). The texts of the other forms stay. */
  texts?: Parameters<typeof setTicketMessages>[2];
}

/** Saves settings of tickets and tells the bot. */
export async function saveTicketSettings(
  guildId: string,
  patch: Omit<Parameters<typeof upsertTicketSettings>[2], "messages">,
  { startOver = false, texts }: TicketSave = {},
): Promise<{ botKnows: boolean }> {
  if (texts) await setTicketMessages(supabaseAdmin, guildId, texts);
  await upsertTicketSettings(supabaseAdmin, guildId, patch);
  if (startOver) await clearProblems(supabaseAdmin, { guildId, feature: "tickets", subjectId: WHOLE_SERVER });
  const { ok } = await discordBot.refreshServer(guildId);
  revalidatePath(discordServerPath(guildId), "layout");
  return { botKnows: ok };
}
