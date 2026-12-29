"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { nameInviteLink } from "@repo/supabase/queries/discord/servers/invites";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/pages";
import { discordInviteNameSchema, discordNewInviteSchema } from "@/schemas/discord/invites";
import { makeInviteLink } from "@/server/discord/invites/make-link";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { countSend } from "@/server/discord/servers/send-limit";

/** Gives an invite link a name of its own on our page, or takes it away. Discord doesn't show it. */
export async function nameDiscordInvite(input: z.input<typeof discordInviteNameSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: discordInviteNameSchema, tag: "discord.invite-name", failed: "Couldn't save that name. Try again in a minute." },
    async (_, { guildId, code, name }) => {
      if (!(await nameInviteLink(supabaseAdmin, guildId, code, name || null))) {
        throw new ActionError("That link isn't in our list any more. Reload the page to see the ones that are.");
      }
      revalidatePath(discordServerPath(guildId), "layout");
      return {};
    },
  );
}

/** Makes a new invite link in Discord with a name, to share in one place and see what it brings in. */
export async function createDiscordInviteLink(
  input: z.input<typeof discordNewInviteSchema>,
): Promise<DiscordActionResult<{ code: string; named: boolean }>> {
  return discordServerAction(
    input,
    {
      schema: discordNewInviteSchema,
      tag: "discord.invite-create",
      failed: "That didn't work, and the link may or may not be made. Reload the page to see if it's there before you try again.",
    },
    async ({ server, settings }, { guildId, channelId, name }) => {
      if (!settings.invites_enabled) {
        throw new ActionError("Switch on the counting first. Without it, nobody who joins with this link is counted.");
      }
      countSend(guildId);
      const made = await makeInviteLink(server, { channelId, name });
      revalidatePath(discordServerPath(guildId), "layout");
      return made;
    },
  );
}
