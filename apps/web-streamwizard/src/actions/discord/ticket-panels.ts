"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  createTicketPanel,
  deleteTicketPanel,
  getTicketPanel,
  isPanelNameTaken,
  type TicketPanelInput,
  updateTicketPanel,
} from "@repo/supabase/queries/discord/servers/ticket-panels";
import { listTicketCategories } from "@repo/supabase/queries/tickets/config";
import { getTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/pages";
import { designProblem, readDesign, toDesign } from "@/lib/discord/tickets/panel";
import { ticketPanelFormSchema, ticketPanelIdSchema } from "@/schemas/discord/tickets";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import { checkPostChannel } from "@/server/discord/servers/checked-ids";
import { countSend } from "@/server/discord/servers/send-limit";
import { type PanelPost, postPanel } from "@/server/discord/tickets/post-panel";

const PANEL_GONE = "This panel was deleted in the meantime. Reload the page to see what's left.";

/** Makes the panel, or changes the one with this id. */
async function savePanel(guildId: string, panelId: string | undefined, panel: TicketPanelInput): Promise<string> {
  try {
    const saved = panelId
      ? await updateTicketPanel(supabaseAdmin, guildId, panelId, panel)
      : await createTicketPanel(supabaseAdmin, guildId, panel);
    if (saved) return saved.id;
  } catch (error) {
    throw isPanelNameTaken(error) ? new ActionError(`There is a panel called "${panel.name}" already. Give this one another name.`) : error;
  }
  throw new ActionError(PANEL_GONE);
}

/** Saves a panel, and posts it or brings the one in Discord up to date. */
export async function saveDiscordTicketPanel(input: z.input<typeof ticketPanelFormSchema>): Promise<DiscordActionResult<PanelPost>> {
  return discordServerAction(
    input,
    { schema: ticketPanelFormSchema, tag: "discord.ticket-panel", failed: "Couldn't save the panel. Try again in a minute." },
    async ({ server }, { guildId, panelId, name, subjectIds, channelId, ...text }) => {
      const [current, subjects, settings] = await Promise.all([
        panelId ? getTicketPanel(supabaseAdmin, guildId, panelId) : null,
        listTicketCategories(supabaseAdmin, guildId),
        getTicketSettings(supabaseAdmin, guildId),
      ]);
      if (panelId && !current) throw new ActionError(PANEL_GONE);
      // In the order of the list, and only what is in it: one may be deleted since the page was opened.
      const offered = subjects.filter(({ id, archived_at }) => !archived_at && subjectIds.includes(id));
      if (offered.length === 0) throw new ActionError("Choose at least one subject people can pick.");
      if (!offered.some(({ enabled }) => enabled)) {
        throw new ActionError('Every subject you chose is switched off. Choose another one, or open the subject and check "People can pick this now".');
      }
      const design = toDesign(text, current && readDesign(current.panel));
      const problem = designProblem(design);
      if (problem) throw new ActionError(problem);
      if (channelId !== current?.channel_id) await checkPostChannel(server, channelId, ["EmbedLinks"]);

      if (settings?.enabled) countSend(guildId);
      const savedId = await savePanel(guildId, current?.id, { name, panel: design, category_ids: offered.map(({ id }) => id) });
      const post = settings?.enabled
        ? await postPanel(guildId, savedId, channelId)
        : { notPosted: "Tickets are off. Switch them on, then post the panel." };
      revalidatePath(discordServerPath(guildId), "layout");
      return post;
    },
  );
}

/** Takes a panel out of Discord. It stays here, to post again later. */
export async function takeDownDiscordTicketPanel(input: z.input<typeof ticketPanelIdSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: ticketPanelIdSchema, tag: "discord.ticket-panel-take-down", failed: "Couldn't take the panel away. Try again in a minute." },
    async (_, { guildId, panelId }) => {
      const answer = await discordBot.removeTicketPanel(guildId, panelId);
      revalidatePath(discordServerPath(guildId), "layout");
      if (!answer.ok) throw new ActionError(answer.error);
      return {};
    },
  );
}

/** Takes a panel out of Discord and deletes it. Tickets that were opened with it stay. */
export async function deleteDiscordTicketPanel(input: z.input<typeof ticketPanelIdSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: ticketPanelIdSchema, tag: "discord.ticket-panel-delete", failed: "Couldn't delete the panel. Try again in a minute." },
    async (_, { guildId, panelId }) => {
      const panel = await getTicketPanel(supabaseAdmin, guildId, panelId);
      // Without the row nobody knows which message it was, so Discord comes first.
      if (panel?.channel_id) {
        const answer = await discordBot.removeTicketPanel(guildId, panelId);
        if (!answer.ok) throw new ActionError(`The panel is still in Discord, so it isn't deleted yet. ${answer.error}`);
      }
      if (panel) await deleteTicketPanel(supabaseAdmin, guildId, panelId);
      revalidatePath(discordServerPath(guildId), "layout");
      return {};
    },
  );
}
