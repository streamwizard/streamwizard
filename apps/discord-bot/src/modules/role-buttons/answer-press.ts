import {
  DiscordAPIError,
  MessageFlags,
  RESTJSONErrorCodes,
  type ButtonInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { reportError } from "@repo/sentry";
import { startPress, type Press } from "./press-limits";

// What every press on a button about a role, and every choice in a role
// dropdown, has in common. The answer is only for whoever did it.

type RoleInteraction = ButtonInteraction | StringSelectMenuInteraction;
/** The same interaction, in a server the bot knows. */
type Cached<T extends RoleInteraction> = T extends ButtonInteraction
  ? ButtonInteraction<"cached">
  : StringSelectMenuInteraction<"cached">;

export const PRESS_FAILED = "That didn't work. Look at your roles, then try again in a minute.";

const inWords = new Intl.ListFormat("en");
export const mentions = (roleIds: readonly string[]): string =>
  inWords.format(roleIds.map((roleId) => `<@&${roleId}>`));

/** The line about the roles that made room for another one, if any did. */
export const cameOff = (roleIds: readonly string[]): string[] =>
  roleIds.length > 0 ? [`Off: ${mentions(roleIds)}.`] : [];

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
async function claim(interaction: RoleInteraction): Promise<boolean> {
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
export async function answerPress<T extends RoleInteraction>(
  interaction: T,
  roleId: Press["roleId"],
  work: (press: Cached<T>) => Promise<string>,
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
    const answer = await work(interaction as Cached<T>).catch((error: unknown) => {
      reportError(error, "discord-bot role-buttons: press", { guildId });
      return PRESS_FAILED;
    });
    // The answer may have expired by now, and the role is what counts.
    await interaction.editReply({ content: answer, allowedMentions: { parse: [] } }).catch(() => {});
  } finally {
    started();
  }
}
