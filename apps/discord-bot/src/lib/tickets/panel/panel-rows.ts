import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from "discord.js";
import type { ButtonStyle as PanelButtonStyle, TicketPanel } from "@repo/discord-message";
import type { TicketCategory } from "@repo/supabase/queries/tickets/config";
import type { ExtraActionRow } from "@/lib/built-message";
import { TICKET_IDS, ticketId } from "@/lib/tickets/ids";

// The Create Ticket controls the bot puts under the designed panel. Pure: no
// env, no DB, so it is tested on its own.

const BUTTONS_PER_ROW = 5;

const STYLES: Record<PanelButtonStyle, ButtonStyle> = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
};

/** The custom ids of a panel's controls. */
export interface PanelIds {
  /** The button of a category, or without one the button that asks which. */
  button: (categorySlug?: string) => string;
  menu: string;
}

const OWN_PANEL: PanelIds = { button: (slug) => ticketId(TICKET_IDS.create, slug), menu: TICKET_IDS.pickCategory };

function singleButton(panel: TicketPanel, ids: PanelIds): ExtraActionRow[] {
  const button = new ButtonBuilder()
    .setCustomId(ids.button())
    .setLabel(panel.buttonLabel)
    .setStyle(STYLES[panel.buttonStyle]);
  if (panel.buttonEmoji) button.setEmoji(panel.buttonEmoji);
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(button).toJSON()];
}

/**
 * The controls under the panel. A per-category layout needs categories to
 * show; with none (or one, where a menu of one would be silly) it falls back
 * to the single button, which answers "not set up yet" on its own.
 */
export function panelRows(panel: TicketPanel, categories: TicketCategory[], ids: PanelIds = OWN_PANEL): ExtraActionRow[] {
  if (panel.layout === "button" || categories.length < 2) return singleButton(panel, ids);

  if (panel.layout === "menu") {
    const select = new StringSelectMenuBuilder()
      .setCustomId(ids.menu)
      .setPlaceholder(panel.menuPlaceholder)
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(
        categories.map((category) => ({
          label: category.name,
          value: category.slug,
          ...(category.description ? { description: category.description } : {}),
          ...(category.emoji ? { emoji: category.emoji } : {}),
        })),
      );
    return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select).toJSON()];
  }

  const rows: ExtraActionRow[] = [];
  for (let i = 0; i < categories.length; i += BUTTONS_PER_ROW) {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      categories.slice(i, i + BUTTONS_PER_ROW).map((category) => {
        const button = new ButtonBuilder()
          .setCustomId(ids.button(category.slug))
          .setLabel(category.name.slice(0, 80))
          .setStyle(STYLES[panel.buttonStyle]);
        if (category.emoji) button.setEmoji(category.emoji);
        return button;
      }),
    );
    rows.push(row.toJSON());
  }
  return rows;
}

