"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { createTicketPanel, type DiscordTicketPanel, isPanelNameTaken, listTicketPanels } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { isActiveCategory, listTicketCategories } from "@repo/supabase/queries/tickets/config";
import { ensureServerTicketDefaults } from "@repo/supabase/queries/tickets/server-defaults";
import { getTicketSettings, upsertTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/pages";
import { FIRST_PANEL, toDesign } from "@/lib/discord/tickets/panel";
import { ticketSettingsSchema, ticketSetUpSchema, ticketSwitchSchema } from "@/schemas/discord/tickets";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import { checkPostChannel, checkRole } from "@/server/discord/servers/checked-ids";
import { countSend } from "@/server/discord/servers/send-limit";
import { placeForTickets } from "@/server/discord/tickets/place";
import { type PanelPost, postPanel } from "@/server/discord/tickets/post-panel";
import { saveTicketSettings } from "@/server/discord/tickets/save-settings";
import { checkNewRoles } from "@/server/discord/tickets/subject-rules";

const MAIN_PANEL = "Main panel";

/** By name: a server can have other panels before it in the list. A name counts once per server, whatever its capitals. */
const findMainPanel = (panels: readonly DiscordTicketPanel[]) => panels.find(({ name }) => name.trim().toLowerCase() === MAIN_PANEL.toLowerCase());

/** The panel this server has, or a first one with every subject on it. Two set-ups at once end up with the same one. */
async function findFirstPanel(guildId: string): Promise<string> {
  const [subjects, panels] = await Promise.all([listTicketCategories(supabaseAdmin, guildId), listTicketPanels(supabaseAdmin, guildId)]);
  const there = findMainPanel(panels) ?? panels[0];
  if (there) return there.id;
  try {
    const made = await createTicketPanel(supabaseAdmin, guildId, {
      name: MAIN_PANEL,
      panel: toDesign(FIRST_PANEL, null),
      category_ids: subjects.filter(isActiveCategory).map(({ id }) => id),
    });
    return made.id;
  } catch (error) {
    if (!isPanelNameTaken(error)) throw error;
    const made = findMainPanel(await listTicketPanels(supabaseAdmin, guildId));
    if (!made) throw error;
    return made.id;
  }
}

/**
 * The first set-up: saves who answers and where, gives the server a few
 * subjects and a panel, switches tickets on and posts the panel. When it breaks
 * off, trying again goes on from what is there.
 */
export async function setUpDiscordTickets(input: z.input<typeof ticketSetUpSchema>): Promise<DiscordActionResult<PanelPost>> {
  return discordServerAction(
    input,
    { schema: ticketSetUpSchema, tag: "discord.tickets-set-up", failed: "Couldn't finish the set-up. Reload the page to see how far it got, then try again." },
    async ({ server }, { guildId, staffRoleId, channelId, discordCategoryId }) => {
      const saved = await getTicketSettings(supabaseAdmin, guildId);
      // All of these before anything is made or saved.
      await checkRole(server, staffRoleId);
      await checkPostChannel(server, channelId, ["EmbedLinks"]);
      countSend(guildId);
      const place = await placeForTickets(server, discordCategoryId, saved?.category_id ?? null);
      await upsertTicketSettings(supabaseAdmin, guildId, { staff_role_id: staffRoleId, category_id: place });

      await ensureServerTicketDefaults(supabaseAdmin, guildId);
      const panelId = await findFirstPanel(guildId);

      await upsertTicketSettings(supabaseAdmin, guildId, { enabled: true });
      const post = await postPanel(guildId, panelId, channelId);
      await discordBot.refreshServer(guildId, { switchedOn: ["tickets"] });
      revalidatePath(discordServerPath(guildId), "layout");
      return post;
    },
  );
}

/** Switches tickets on or off. The ones that are open stay open, and can still be closed. */
export async function setDiscordTickets(input: z.input<typeof ticketSwitchSchema>): Promise<DiscordActionResult<{ botKnows: boolean }>> {
  return discordServerAction(
    input,
    { schema: ticketSwitchSchema, tag: "discord.tickets-switch", failed: "Couldn't save that switch. Try again in a minute." },
    async (_, { guildId, enabled }) => {
      if (enabled) {
        const saved = await getTicketSettings(supabaseAdmin, guildId);
        if (!saved?.staff_role_id) throw new ActionError("Pick the role of the people who answer tickets first.");
        if (!saved.category_id) throw new ActionError("Pick where the ticket channels go first.");
      }
      await upsertTicketSettings(supabaseAdmin, guildId, { enabled });
      if (!enabled) await clearProblems(supabaseAdmin, { guildId, feature: "tickets" });
      const { ok } = await discordBot.refreshServer(guildId, enabled ? { switchedOn: ["tickets"] } : {});
      revalidatePath(discordServerPath(guildId), "layout");
      return { botKnows: ok };
    },
  );
}

/** Saves who answers tickets, who can't open one, and where their channels go. */
export async function saveDiscordTicketSettings(input: z.input<typeof ticketSettingsSchema>): Promise<DiscordActionResult<{ botKnows: boolean }>> {
  return discordServerAction(
    input,
    { schema: ticketSettingsSchema, tag: "discord.tickets-settings", failed: "Couldn't save that. Try again in a minute." },
    async ({ server }, { guildId, staffRoleId, discordCategoryId, maxOpenPerMember, blockedRoleIds, hideTaken }) => {
      const saved = await getTicketSettings(supabaseAdmin, guildId);
      const newRole = staffRoleId !== saved?.staff_role_id;
      if (newRole) await checkRole(server, staffRoleId);
      await checkNewRoles(server, blockedRoleIds, saved?.blocked_role_ids);
      // Then it makes one in Discord.
      if (discordCategoryId === null) countSend(guildId);
      const place = await placeForTickets(server, discordCategoryId, saved?.category_id ?? null);

      return saveTicketSettings(
        guildId,
        {
          staff_role_id: staffRoleId,
          category_id: place,
          max_open_per_user: maxOpenPerMember,
          blocked_role_ids: blockedRoleIds,
          claim_hides_from_other_staff: hideTaken,
        },
        { startOver: newRole || place !== saved?.category_id },
      );
    },
  );
}
