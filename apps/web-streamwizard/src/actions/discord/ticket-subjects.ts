"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { type DiscordTicketPanel, listTicketPanels, updateTicketPanel } from "@repo/supabase/queries/discord/servers/ticket-panels";
import {
  isTicketSubjectLimitError,
  listCategoryFormFields,
  listTicketCategories,
  removeTicketCategory,
  reorderTicketCategories,
  TICKET_ACTIVE_LIMIT,
  uniqueTicketSlug,
} from "@repo/supabase/queries/tickets/config";
import { isTicketFormChangedError, saveTicketCategory } from "@repo/supabase/queries/tickets/save-category";
import { ActionError } from "@/lib/action-error";
import { discordServerPath } from "@/lib/discord/pages";
import { openingProblem, toOpening } from "@/lib/discord/tickets/opening";
import { ticketSubjectIdSchema, ticketSubjectOrderSchema, ticketSubjectSchema } from "@/schemas/discord/tickets";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import { updatePanels, updatePanelsWith } from "@/server/discord/tickets/post-panel";
import { QUESTIONS_CHANGED, toFormFields } from "@/server/discord/tickets/questions";
import { toSubjectRules } from "@/server/discord/tickets/subject-rules";

const LIST_FULL = `Discord shows ${TICKET_ACTIVE_LIMIT} subjects at most. Delete one to make room.`;
const SUBJECT_GONE = "This subject was deleted in the meantime. Reload the page to see what's left.";

interface SavedSubject {
  /** False: nobody can pick it yet, because no panel offers it. */
  onPanel: boolean;
  /** The panels that Discord still shows the old way. */
  oldPanels: string[];
}

/** Puts a new subject on the panel when there is only one, and gives the panels as they are after that. */
async function offerNewSubject(guildId: string, subjectId: string, others: readonly { id: string }[]): Promise<DiscordTicketPanel[]> {
  const panels = await listTicketPanels(supabaseAdmin, guildId);
  const [only, ...more] = panels;
  if (!only || more.length > 0) return panels;
  // A panel keeps the ids of deleted subjects, and there is a limit to how many ids fit.
  const offered = only.category_ids.filter((categoryId) => others.some(({ id }) => id === categoryId));
  const updated = await updateTicketPanel(supabaseAdmin, guildId, only.id, { category_ids: [...offered, subjectId] });
  return updated ? [updated] : [];
}

/** Saves what a ticket can be about, with its questions. A new one goes on the panel when there is only one. */
export async function saveDiscordTicketSubject(input: z.input<typeof ticketSubjectSchema>): Promise<DiscordActionResult<SavedSubject>> {
  return discordServerAction(
    input,
    { schema: ticketSubjectSchema, tag: "discord.ticket-subject", failed: "Couldn't save all of that. Reload the page to see what is there before you try again." },
    async ({ server }, { guildId, subjectId, name, description, emoji, enabled, questions, opening: text, ...options }) => {
      const subjects = await listTicketCategories(supabaseAdmin, guildId);
      const current = subjects.find(({ id, archived_at }) => id === subjectId && !archived_at);
      if (subjectId && !current) throw new ActionError(SUBJECT_GONE);
      const others = subjects.filter(({ id, archived_at }) => !archived_at && id !== subjectId);
      if (!current && others.length >= TICKET_ACTIVE_LIMIT) throw new ActionError(LIST_FULL);
      const fields = toFormFields(questions, current ? await listCategoryFormFields(supabaseAdmin, current.id) : []);
      const opening = toOpening(text, current?.opening_message);
      const problem = opening && openingProblem(opening);
      if (problem) throw new ActionError(problem);
      // The last thing that can refuse: from here on it is saved.
      const rules = await toSubjectRules(server, options, current);

      const values = { name, description, emoji, enabled, opening_message: opening, ...rules };
      const added = {
        slug: uniqueTicketSlug(name, subjects.map(({ slug }) => slug), "subject"),
        position: Math.max(-1, ...subjects.map(({ position }) => position)) + 1,
      };
      const savedId = await saveTicketCategory(
        supabaseAdmin,
        guildId,
        current ? { id: current.id, values, fields } : { values: { ...values, ...added }, fields },
      ).catch((error: unknown) => {
        // Somebody else took the last place, or changed the questions, since they were read above.
        if (isTicketSubjectLimitError(error)) throw new ActionError(LIST_FULL);
        throw isTicketFormChangedError(error) ? new ActionError(QUESTIONS_CHANGED) : error;
      });
      if (savedId === null) throw new ActionError(SUBJECT_GONE);
      // They were about the old place. What is still wrong, the bot says again.
      if (current && current.discord_category_id !== rules.discord_category_id) {
        await clearProblems(supabaseAdmin, { guildId, feature: "tickets", subjectId: current.id });
      }

      const panels = current ? await listTicketPanels(supabaseAdmin, guildId) : await offerNewSubject(guildId, savedId, others);
      const oldPanels = await updatePanelsWith(guildId, savedId, panels);
      await discordBot.refreshServer(guildId);
      revalidatePath(discordServerPath(guildId), "layout");
      return { onPanel: panels.some(({ category_ids }) => category_ids.includes(savedId)), oldPanels };
    },
  );
}

/** Takes a subject away. Tickets about it stay as they are. */
export async function deleteDiscordTicketSubject(
  input: z.input<typeof ticketSubjectIdSchema>,
): Promise<DiscordActionResult<Pick<SavedSubject, "oldPanels">>> {
  return discordServerAction(
    input,
    { schema: ticketSubjectIdSchema, tag: "discord.ticket-subject-delete", failed: "Couldn't delete that. Try again in a minute." },
    async (_, { guildId, subjectId }) => {
      const subjects = await listTicketCategories(supabaseAdmin, guildId);
      // Deleting it a second time takes nothing away.
      const takesAway = subjects.some(({ id, archived_at }) => id === subjectId && !archived_at);
      await removeTicketCategory(supabaseAdmin, guildId, subjectId);
      const oldPanels = await updatePanelsWith(guildId, subjectId, await listTicketPanels(supabaseAdmin, guildId), { takesAway });
      await discordBot.refreshServer(guildId);
      revalidatePath(discordServerPath(guildId), "layout");
      return { oldPanels };
    },
  );
}

/** Saves the order people see the subjects in. */
export async function reorderDiscordTicketSubjects(
  input: z.input<typeof ticketSubjectOrderSchema>,
): Promise<DiscordActionResult<Pick<SavedSubject, "oldPanels">>> {
  return discordServerAction(
    input,
    { schema: ticketSubjectOrderSchema, tag: "discord.ticket-subject-order", failed: "Couldn't save that order. Try again in a minute." },
    async (_, { guildId, subjectIds }) => {
      const before = (await listTicketCategories(supabaseAdmin, guildId)).map(({ id }) => id);
      // One that was added in the meantime goes last, one that was deleted is left out.
      const order = [...new Set([...subjectIds.filter((id) => before.includes(id)), ...before])];
      await reorderTicketCategories(supabaseAdmin, guildId, order);

      const shown = (ids: readonly string[], offered: readonly string[]) => ids.filter((id) => offered.includes(id)).join();
      const panels = await listTicketPanels(supabaseAdmin, guildId);
      const oldPanels = await updatePanels(guildId, panels.filter(({ category_ids: offered }) => shown(order, offered) !== shown(before, offered)));
      await discordBot.refreshServer(guildId);
      revalidatePath(discordServerPath(guildId), "layout");
      return { oldPanels };
    },
  );
}
