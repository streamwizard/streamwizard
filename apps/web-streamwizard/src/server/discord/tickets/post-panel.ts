import "server-only";

import type { DiscordTicketPanel } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { readDesign } from "@/lib/discord/tickets/panel";
import { discordBot } from "@/server/discord/servers/bot";
import { maySend } from "@/server/discord/servers/send-limit";

/** What was saved is saved, whatever the bot says. `notPosted`: why it isn't in Discord, as a sentence, or null when it is. */
export interface PanelPost {
  notPosted: string | null;
}

interface UpdateOptions {
  /** A subject went off them: that is always possible, so it doesn't count for the send limit. */
  takesAway?: boolean;
}

export async function postPanel(guildId: string, panelId: string, channelId: string): Promise<PanelPost> {
  const answer = await discordBot.publishTicketPanel(guildId, panelId, { channelId });
  return { notPosted: answer.ok ? null : answer.error };
}

/**
 * Brings these panels up to date, as far as they name their subjects on a
 * button or in a list. One with a single button asks the bot for the subjects
 * when it is pressed. Gives the names of the panels that Discord still shows
 * the old way: all of them when this server was sent too much already.
 */
export async function updatePanels(
  guildId: string,
  panels: readonly DiscordTicketPanel[],
  { takesAway = false }: UpdateOptions = {},
): Promise<string[]> {
  const shown = panels.filter(({ channel_id: channelId, panel }) => channelId && readDesign(panel)?.layout !== "button");
  if (shown.length > 0 && !takesAway && !maySend(guildId)) return shown.map(({ name }) => name);
  const old = await Promise.all(
    shown.map(async ({ id, name, channel_id: channelId }) =>
      channelId && (await postPanel(guildId, id, channelId)).notPosted ? [name] : [],
    ),
  );
  return old.flat();
}

export const updatePanelsWith = (
  guildId: string,
  subjectId: string,
  panels: readonly DiscordTicketPanel[],
  options?: UpdateOptions,
): Promise<string[]> => updatePanels(guildId, panels.filter(({ category_ids: subjectIds }) => subjectIds.includes(subjectId)), options);
