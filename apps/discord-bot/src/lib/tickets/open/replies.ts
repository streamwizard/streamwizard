import { MessageFlags } from "discord.js";
import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  MessageContextMenuCommandInteraction,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
  UserContextMenuCommandInteraction,
} from "discord.js";
import { expireReply } from "@/lib/ephemeral";

// How the bot answers somebody who is opening a ticket: always one message
// that only they see.

/** Where a ticket can start. All of these can show the form. */
export type OpenInteraction =
  | ButtonInteraction
  | StringSelectMenuInteraction
  | ChatInputCommandInteraction
  | MessageContextMenuCommandInteraction
  | UserContextMenuCommandInteraction;

export type AnyOpenInteraction = OpenInteraction | ModalSubmitInteraction;

/**
 * Picked from the bot's own ephemeral "which category?" prompt, directly or
 * through the form it led to. Answers then replace that prompt instead of
 * stacking a second ephemeral message under it.
 */
function fromPicker(interaction: AnyOpenInteraction) {
  const onMessage = interaction.isStringSelectMenu() || (interaction.isModalSubmit() && interaction.isFromMessage());
  return onMessage && interaction.message.flags.has(MessageFlags.Ephemeral) ? interaction : null;
}

/** A one-off ephemeral answer that removes itself after a few minutes. */
export async function answer(interaction: AnyOpenInteraction, content: string): Promise<void> {
  if (!(await inPlace(interaction, (picker) => picker.update({ content, components: [] })))) {
    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  }
  expireReply(interaction);
}

/** Acknowledges before the slow part. `finish` then writes the answer. */
export async function defer(interaction: AnyOpenInteraction): Promise<void> {
  if (!(await inPlace(interaction, (picker) => picker.deferUpdate()))) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }
}

/**
 * Runs `respond` on the prompt when there is one. False when there isn't, or
 * when the prompt already expired while the form was open, so the caller
 * answers with a fresh message instead.
 */
async function inPlace(
  interaction: AnyOpenInteraction,
  respond: (picker: NonNullable<ReturnType<typeof fromPicker>>) => Promise<unknown>,
): Promise<boolean> {
  const picker = fromPicker(interaction);
  if (!picker) return false;
  try {
    await respond(picker);
    return true;
  } catch (error) {
    if (interaction.replied || interaction.deferred) throw error;
    return false;
  }
}

/** Writes the answer after `defer`. */
export async function finish(interaction: AnyOpenInteraction, content: string): Promise<void> {
  await interaction.editReply({ content, components: [] });
  expireReply(interaction);
}
