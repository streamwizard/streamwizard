"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  createTicketCategory,
  createTicketProduct,
  isActiveCategory,
  isActiveProduct,
  listTicketCategories,
  listTicketProducts,
  removeTicketCategory,
  removeTicketProduct,
  reorderTicketCategories,
  reorderTicketProducts,
  seedCategoryForm,
  TICKET_ACTIVE_LIMIT,
  TICKET_DESCRIPTION_MAX,
  TICKET_NAME_MAX,
  uniqueTicketSlug,
  updateTicketCategory,
  updateTicketProduct,
} from "@repo/supabase/queries/tickets/config";
import { parseTicketPanel } from "@repo/discord-message";
import { discordEmojiSchema } from "@repo/schemas/discord-emoji";
import { getTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { logged } from "@/lib/admin-log/logged";
import { assertChannel, assertRole } from "@/lib/discord/api";
import {
  DashboardError,
  parseId,
  parseInput,
  parseOrder,
  refreshBotCache,
  requireDiscordAdmin,
  toActionError,
  type DiscordActionResult,
} from "@/lib/discord/action";
import { recordChange } from "@/lib/discord/audit";
import { callBot } from "@/lib/discord/bot-bridge";
import { nullableSnowflakeSchema, ticketCategoryRulesSchema, type TicketCategoryRulesInput } from "@/schemas/discord";
import type { TicketOptionRemoveResult } from "@/types/discord";

// Ticket categories and products: what a ticket is filed under and what it is
// about. Every action ends the same way: audit row, bot cache refresh (a
// failed refresh is a warning, the save already landed), revalidate.

const categorySchema = z.object({
  name: z.string().trim().min(1, "Give the category a name.").max(TICKET_NAME_MAX),
  description: z.string().trim().max(TICKET_DESCRIPTION_MAX),
  emoji: discordEmojiSchema.nullable(),
  enabled: z.boolean(),
  discordCategoryId: nullableSnowflakeSchema,
});
type TicketCategoryFormInput = z.infer<typeof categorySchema>;

const productSchema = z.object({
  label: z.string().trim().min(1, "Give the product a name.").max(TICKET_NAME_MAX),
  description: z.string().trim().max(TICKET_DESCRIPTION_MAX),
  emoji: discordEmojiSchema.nullable(),
});
type TicketProductFormInput = z.infer<typeof productSchema>;

const GONE = "That one doesn't exist anymore. Refresh the page?";
const tooMany = (what: string) =>
  `Discord fits ${TICKET_ACTIVE_LIMIT} ${what} in a menu. Archive or remove one first.`;

/**
 * `categoriesChanged`: a posted panel that lists the categories (a button
 * each, or a menu) is brought in line, which also makes the bot re-read.
 */
async function finish(guildId: string, categoriesChanged = false): Promise<DiscordActionResult> {
  if (categoriesChanged) {
    const settings = await getTicketSettings(supabaseAdmin, guildId);
    if (settings?.panel_channel_id && parseTicketPanel(settings.panel).layout !== "button") {
      revalidatePath("/discord", "layout");
      const posted = await callBot(guildId, "/ticket-panel", {}, { timeoutMs: 60_000 });
      return {
        error: null,
        warning: posted.ok ? null : `Saved, but the panel in Discord wasn't updated (${posted.error}).`,
      };
    }
  }

  return refreshBotCache(guildId, "/cache/tickets");
}

// Categories ------------------------------------------------------------------

export async function createTicketCategoryAction(input: TicketCategoryFormInput): Promise<DiscordActionResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const next = parseInput(categorySchema, input);
    if (next.discordCategoryId) await assertChannel(next.discordCategoryId, ["category"]);

    const existing = await listTicketCategories(supabaseAdmin, guildId);
    if (existing.filter(isActiveCategory).length >= TICKET_ACTIVE_LIMIT) throw new DashboardError(tooMany("categories"));

    const created = await logged(userId, "tickets.create-category", (category) => ({ target: category.id }), () =>
      createTicketCategory(supabaseAdmin, guildId, {
        slug: uniqueTicketSlug(
          next.name,
          existing.map((c) => c.slug),
          "category",
        ),
        position: existing.length,
        name: next.name,
        description: next.description,
        emoji: next.emoji,
        enabled: next.enabled,
        discord_category_id: next.discordCategoryId,
      }),
    );

    await recordChange({
      userId,
      guildId,
      section: "tickets",
      action: "create",
      after: { category: created.name, slug: created.slug },
    });
    // Starts with the standard questions; the category's page changes them.
    await seedCategoryForm(supabaseAdmin, created.id);
    return await finish(guildId, true);
  } catch (error) {
    return toActionError(error, "create ticket category", "Couldn't add the category. Try again?");
  }
}

export async function updateTicketCategoryAction(
  id: string,
  input: TicketCategoryFormInput,
): Promise<DiscordActionResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const optionId = parseId(id, GONE);
    const next = parseInput(categorySchema, input);
    const current = (await listTicketCategories(supabaseAdmin, guildId)).find((c) => c.id === optionId);
    if (!current) throw new DashboardError(GONE);

    // Only a changed id is checked, so a category channel deleted in Discord
    // doesn't block renaming the ticket category that pointed at it.
    if (next.discordCategoryId && next.discordCategoryId !== current.discord_category_id) {
      await assertChannel(next.discordCategoryId, ["category"]);
    }

    const after = {
      name: next.name,
      description: next.description,
      emoji: next.emoji,
      enabled: next.enabled,
      discord_category_id: next.discordCategoryId,
    };
    const saved = await logged(userId, "tickets.save-category", { target: current.id }, () =>
      updateTicketCategory(supabaseAdmin, guildId, current.id, after),
    );
    if (!saved) throw new DashboardError(GONE);

    await recordChange({
      userId,
      guildId,
      section: "tickets",
      before: {
        name: current.name,
        description: current.description,
        emoji: current.emoji,
        enabled: current.enabled,
        discord_category_id: current.discord_category_id,
      },
      after,
    });
    return await finish(guildId, true);
  } catch (error) {
    return toActionError(error, "update ticket category", "Couldn't save the category. Try again?");
  }
}

/** Who works a category's tickets, who may open them, how many, and what the channel is called. */
export async function saveTicketCategoryRulesAction(id: string, input: TicketCategoryRulesInput): Promise<DiscordActionResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const optionId = parseId(id, GONE);
    const next = parseInput(ticketCategoryRulesSchema, input);
    const current = (await listTicketCategories(supabaseAdmin, guildId)).find((c) => c.id === optionId);
    if (!current) throw new DashboardError(GONE);

    // Only roles that are new to the category are checked, so one deleted in Discord doesn't block the save.
    const known = new Set([...current.staff_role_ids, ...current.ping_role_ids, ...current.required_role_ids]);
    const added = new Set([...next.staffRoleIds, ...next.pingRoleIds, ...next.requiredRoleIds].filter((role) => !known.has(role)));
    for (const role of added) await assertRole(role);

    const after = {
      staff_role_ids: next.staffRoleIds,
      ping_role_ids: next.pingRoleIds,
      required_role_ids: next.requiredRoleIds,
      member_limit: next.memberLimit,
      total_limit: next.totalLimit,
      cooldown_seconds: next.cooldownSeconds,
      slowmode_seconds: next.slowmodeSeconds,
      claiming_enabled: next.claimingEnabled,
      feedback_enabled: next.feedbackEnabled,
      channel_name_template: next.channelNameTemplate,
    };
    const saved = await logged(userId, "tickets.save-category", { target: current.id }, () =>
      updateTicketCategory(supabaseAdmin, guildId, current.id, after),
    );
    if (!saved) throw new DashboardError(GONE);

    await recordChange({
      userId,
      guildId,
      section: "tickets",
      before: Object.fromEntries(Object.keys(after).map((key) => [key, current[key as keyof typeof after]])),
      after,
    });
    return await finish(guildId);
  } catch (error) {
    return toActionError(error, "save ticket category rules", "Couldn't save the category. Try again?");
  }
}

export async function removeTicketCategoryAction(id: string): Promise<TicketOptionRemoveResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const optionId = parseId(id, GONE);
    const current = (await listTicketCategories(supabaseAdmin, guildId)).find((c) => c.id === optionId);
    if (!current) throw new DashboardError(GONE);

    const outcome = await logged(userId, "tickets.remove-category", { target: current.id }, () =>
      removeTicketCategory(supabaseAdmin, guildId, current.id),
    );
    if (!outcome) throw new DashboardError(GONE);

    await recordChange({
      userId,
      guildId,
      section: "tickets",
      action: "delete",
      before: { category: current.name, slug: current.slug },
      after: { category: outcome === "archived" ? "archived" : null },
    });
    return { ...(await finish(guildId, true)), outcome };
  } catch (error) {
    return toActionError(error, "remove ticket category", "Couldn't remove the category. Try again?");
  }
}

export async function restoreTicketCategoryAction(id: string): Promise<DiscordActionResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const optionId = parseId(id, GONE);
    const existing = await listTicketCategories(supabaseAdmin, guildId);
    const current = existing.find((c) => c.id === optionId);
    if (!current) throw new DashboardError(GONE);
    if (existing.filter(isActiveCategory).length >= TICKET_ACTIVE_LIMIT) throw new DashboardError(tooMany("categories"));

    await logged(userId, "tickets.restore-category", { target: current.id }, () =>
      updateTicketCategory(supabaseAdmin, guildId, current.id, { archived_at: null }),
    );
    await recordChange({
      userId,
      guildId,
      section: "tickets",
      before: { [`category ${current.name}`]: "archived" },
      after: { [`category ${current.name}`]: "restored" },
    });
    return await finish(guildId, true);
  } catch (error) {
    return toActionError(error, "restore ticket category", "Couldn't restore the category. Try again?");
  }
}

export async function reorderTicketCategoriesAction(orderedIds: string[]): Promise<DiscordActionResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const ids = parseOrder(orderedIds);
    await logged(userId, "tickets.reorder-categories", {}, () => reorderTicketCategories(supabaseAdmin, guildId, ids));
    return await finish(guildId, true);
  } catch (error) {
    return toActionError(error, "reorder ticket categories", "Couldn't save the new order. Try again?");
  }
}

// Products --------------------------------------------------------------------

export async function createTicketProductAction(input: TicketProductFormInput): Promise<DiscordActionResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const next = parseInput(productSchema, input);

    const existing = await listTicketProducts(supabaseAdmin, guildId);
    if (existing.filter(isActiveProduct).length >= TICKET_ACTIVE_LIMIT) throw new DashboardError(tooMany("products"));

    const created = await logged(userId, "tickets.create-product", (product) => ({ target: product.id }), () =>
      createTicketProduct(supabaseAdmin, guildId, {
        slug: uniqueTicketSlug(
          next.label,
          existing.map((p) => p.slug),
          "product",
        ),
        position: existing.length,
        ...next,
      }),
    );

    await recordChange({
      userId,
      guildId,
      section: "tickets",
      action: "create",
      after: { product: created.label, slug: created.slug },
    });
    return await finish(guildId);
  } catch (error) {
    return toActionError(error, "create ticket product", "Couldn't add the product. Try again?");
  }
}

export async function updateTicketProductAction(id: string, input: TicketProductFormInput): Promise<DiscordActionResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const optionId = parseId(id, GONE);
    const next = parseInput(productSchema, input);
    const current = (await listTicketProducts(supabaseAdmin, guildId)).find((p) => p.id === optionId);
    if (!current) throw new DashboardError(GONE);

    const saved = await logged(userId, "tickets.save-product", { target: current.id }, () =>
      updateTicketProduct(supabaseAdmin, guildId, current.id, next),
    );
    if (!saved) throw new DashboardError(GONE);

    await recordChange({
      userId,
      guildId,
      section: "tickets",
      before: { label: current.label, description: current.description, emoji: current.emoji },
      after: next,
    });
    return await finish(guildId);
  } catch (error) {
    return toActionError(error, "update ticket product", "Couldn't save the product. Try again?");
  }
}

export async function removeTicketProductAction(id: string): Promise<TicketOptionRemoveResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const optionId = parseId(id, GONE);
    const current = (await listTicketProducts(supabaseAdmin, guildId)).find((p) => p.id === optionId);
    if (!current) throw new DashboardError(GONE);

    const outcome = await logged(userId, "tickets.remove-product", { target: current.id }, () =>
      removeTicketProduct(supabaseAdmin, guildId, current.id),
    );
    if (!outcome) throw new DashboardError(GONE);

    await recordChange({
      userId,
      guildId,
      section: "tickets",
      action: "delete",
      before: { product: current.label, slug: current.slug },
      after: { product: outcome === "archived" ? "archived" : null },
    });
    return { ...(await finish(guildId)), outcome };
  } catch (error) {
    return toActionError(error, "remove ticket product", "Couldn't remove the product. Try again?");
  }
}

export async function restoreTicketProductAction(id: string): Promise<DiscordActionResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const optionId = parseId(id, GONE);
    const existing = await listTicketProducts(supabaseAdmin, guildId);
    const current = existing.find((p) => p.id === optionId);
    if (!current) throw new DashboardError(GONE);
    if (existing.filter(isActiveProduct).length >= TICKET_ACTIVE_LIMIT) throw new DashboardError(tooMany("products"));

    await logged(userId, "tickets.restore-product", { target: current.id }, () =>
      updateTicketProduct(supabaseAdmin, guildId, current.id, { archived_at: null }),
    );
    await recordChange({
      userId,
      guildId,
      section: "tickets",
      before: { [`product ${current.label}`]: "archived" },
      after: { [`product ${current.label}`]: "restored" },
    });
    return await finish(guildId);
  } catch (error) {
    return toActionError(error, "restore ticket product", "Couldn't restore the product. Try again?");
  }
}

export async function reorderTicketProductsAction(orderedIds: string[]): Promise<DiscordActionResult> {
  try {
    const { userId, guildId } = await requireDiscordAdmin();
    const ids = parseOrder(orderedIds);
    await logged(userId, "tickets.reorder-products", {}, () => reorderTicketProducts(supabaseAdmin, guildId, ids));
    return await finish(guildId);
  } catch (error) {
    return toActionError(error, "reorder ticket products", "Couldn't save the new order. Try again?");
  }
}
