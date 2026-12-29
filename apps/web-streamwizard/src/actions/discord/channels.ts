"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { discordServerPath } from "@/lib/discord/pages";
import { makeChannelSchema } from "@/schemas/discord/channels";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { makeChannel, MayNotMakeChannels } from "@/server/discord/servers/make-channel";
import { countSend } from "@/server/discord/servers/send-limit";

/** Makes a text channel in the server, for something the bot posts. `id` is null when the bot may not make channels there. */
export async function makeDiscordChannel(input: z.input<typeof makeChannelSchema>): Promise<DiscordActionResult<{ id: string | null }>> {
  return discordServerAction(
    input,
    { schema: makeChannelSchema, tag: "discord.channels.make", failed: "Couldn't make that channel. Look in Discord to see if it's there before you try again." },
    async (_active, { guildId, name, readOnly }) => {
      countSend(guildId);
      try {
        const id = await makeChannel(guildId, {
          name,
          kind: "text",
          closed: readOnly ? "to_write" : "to_nobody",
          reason: "Made in the StreamWizard dashboard",
        });
        revalidatePath(discordServerPath(guildId), "layout");
        return { id };
      } catch (error) {
        if (error instanceof MayNotMakeChannels) return { id: null };
        throw error;
      }
    },
  );
}
