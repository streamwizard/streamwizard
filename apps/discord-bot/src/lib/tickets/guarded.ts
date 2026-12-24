import { MessageFlags } from "discord.js";
import type { ButtonInteraction, ModalSubmitInteraction, StringSelectMenuInteraction } from "discord.js";
import { reportError } from "@repo/sentry";
import { describeDiscordError } from "@/lib/tickets/manage/actions";

export type TicketInteraction = ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction;

/** Runs what a ticket button, menu or form does. When it fails, whoever used it reads why, as far as Discord says. */
export async function guarded(interaction: TicketInteraction, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    reportError(error, "discord-bot tickets: interaction", { customId: interaction.customId });

    const payload = {
      content: describeDiscordError(error) ?? "Something went wrong with that ticket action.",
      flags: MessageFlags.Ephemeral,
    } as const;
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(payload).catch(() => {});
    } else if (!interaction.isModalSubmit() || interaction.isFromMessage()) {
      await interaction.reply(payload).catch(() => {});
    }
  }
}
