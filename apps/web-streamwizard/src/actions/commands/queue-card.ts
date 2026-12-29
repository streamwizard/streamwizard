"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { ActionError } from "@/lib/action-error";
import { queueCardSchema } from "@/schemas/queue";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import { checkPostChannel } from "@/server/discord/servers/checked-ids";
import { countSend } from "@/server/discord/servers/send-limit";

/** Posts the message with the Join button in a channel, moves it there, or takes it away with `channelId: null`. */
export async function placeQueueCard(input: z.input<typeof queueCardSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: queueCardSchema, tag: "discord.queue-card", failed: "Couldn't change the message in Discord. Try again in a minute." },
    async ({ server }, { guildId, channelId }) => {
      if (channelId !== null) {
        await checkPostChannel(server, channelId);
        countSend(guildId);
      }
      const answer = await discordBot.placeQueueCard(guildId, { channelId });
      // Also after a no: it can be posted while the old one stayed.
      revalidatePath("/dashboard/commands/queue");
      if (!answer.ok) throw new ActionError(answer.error);
      return {};
    },
  );
}
