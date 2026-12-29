import { DiscordAPIError, MessageFlags, RESTJSONErrorCodes, type ButtonInteraction } from "discord.js";
import { reportError } from "@repo/sentry";
import { startPress } from "./press-limits";

// What every press on a button about a role has in common. The answer is only
// for whoever pressed it.

export const PRESS_FAILED = "That didn't work. Look at your roles, then try again in a minute.";

const NOT_NOW = {
  double: "One press is enough. Wait a few seconds if you want to change it again.",
  too_many: "That's a lot of presses. Try again in a minute.",
} as const;

const isCode = (error: unknown, ...codes: number[]) =>
  error instanceof DiscordAPIError && codes.includes(Number(error.code));

/**
 * Says to Discord that we are on it. False when somebody else did: during a
 * deploy two copies of the bot get every press, and Discord accepts the first
 * answer only. Also false when it came too late for an answer. Either way the
 * role is left alone.
 */
async function claim(interaction: ButtonInteraction): Promise<boolean> {
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return true;
  } catch (error) {
    if (isCode(error, RESTJSONErrorCodes.InteractionHasAlreadyBeenAcknowledged, RESTJSONErrorCodes.UnknownInteraction))
      return false;
    throw error;
  }
}

/** Does the work of one press and answers with the sentence it gives, unless this person is pressing too much. */
export async function answerPress(
  interaction: ButtonInteraction,
  roleId: string,
  work: (press: ButtonInteraction<"cached">) => Promise<string>,
): Promise<void> {
  // The bot lost sight of the server for a moment, as in an outage at Discord.
  if (!interaction.inCachedGuild()) {
    await interaction.reply({ content: PRESS_FAILED, flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }
  const { guildId } = interaction;
  const started = startPress({ guildId, userId: interaction.user.id, roleId });
  if (typeof started === "string") {
    // It may have been answered by the other copy already.
    await interaction.reply({ content: NOT_NOW[started], flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  try {
    if (!(await claim(interaction))) return;
    const answer = await work(interaction).catch((error: unknown) => {
      reportError(error, "discord-bot role-buttons: press", { guildId });
      return PRESS_FAILED;
    });
    // The answer may have expired by now, and the role is what counts.
    await interaction.editReply({ content: answer, allowedMentions: { parse: [] } }).catch(() => {});
  } finally {
    started();
  }
}
