import "server-only";

import type { DiscordTicketPanel } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { readDesign } from "@/lib/discord/tickets/panel";
import { discordBot } from "@/server/discord/servers/bot";

/** What was saved is saved, whatever the bot says. `notPosted`: why it isn't in Discord, as a sentence, or null when it is. */
export interface PanelPost {
  notPosted: string | null;
}

export async function postPanel(guildId: string, panelId: string, channelId: string): Promise<PanelPost> {
  const answer = await discordBot.publishTicketPanel(guildId, panelId, { channelId });
  return { notPosted: answer.ok ? null : answer.error };
}

/**
 * Brings these panels up to date, as far as they name their subjects on a
 * button or in a list. One with a single button asks the bot for the subjects
 * when it is pressed. Gives the names of the panels that Discord still shows
 * the old way.
 */
export async function updatePanels(guildId: string, panels: readonly DiscordTicketPanel[]): Promise<string[]> {
  const old = await Promise.all(
    panels.map(async ({ id, name, channel_id: channelId, panel }) => {
      if (!channelId || readDesign(panel)?.layout === "button") return [];
      return (await postPanel(guildId, id, channelId)).notPosted ? [name] : [];
    }),
  );
  return old.flat();
}

export const updatePanelsWith = (guildId: string, subjectId: string, panels: readonly DiscordTicketPanel[]): Promise<string[]> =>
  updatePanels(guildId, panels.filter(({ category_ids: subjectIds }) => subjectIds.includes(subjectId)));
