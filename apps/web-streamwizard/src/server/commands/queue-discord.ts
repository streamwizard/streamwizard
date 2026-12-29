import "server-only";

import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listQueueCards } from "@repo/supabase/queries/discord/servers/queue-cards";
import type { AuthContext } from "@/lib/auth";
import type { DiscordOptions } from "@/lib/workflows/discord-choices";
import { loadStepProducts } from "@/lib/workflows/limits";
import { loadDiscordOptions } from "@/server/workflows/discord-options";
import { botState, type CommandsPageData } from "./load";

/** `cards`: per server, the channel the message with the Join button is in. */
export type QueueDiscord = Pick<CommandsPageData, "bot"> & { discord: DiscordOptions; cards: Record<string, string> };

export async function loadQueueDiscord({ user }: AuthContext): Promise<QueueDiscord> {
  const products = await loadStepProducts(user.id);
  const discord = await loadDiscordOptions(user.id, products);
  const servers = discord.servers?.map(({ id }) => id) ?? [];
  try {
    const cards = await listQueueCards(supabaseAdmin, servers);
    return { bot: botState(products, discord), discord, cards: Object.fromEntries([...cards].map(([id, { channelId }]) => [id, channelId])) };
  } catch (error) {
    // The queue itself still works: say that Discord can't be shown now.
    reportError(error, "queue.discord", { userId: user.id });
    return { bot: botState(products, discord), discord: { ...discord, servers: null }, cards: {} };
  }
}
