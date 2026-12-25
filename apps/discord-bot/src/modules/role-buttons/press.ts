import { DiscordAPIError, MessageFlags, RESTJSONErrorCodes, type ButtonInteraction } from "discord.js";
import { parseRoleButtonId } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import { changeRole } from "@/modules/roles/change-role";
import type { OpenRoleProblem } from "@/modules/roles/open-role";
import { problemsOver, showProblem, ROLE_PROBLEMS } from "@/modules/welcome/problems";
import { isInDesign } from "./designs";
import { startPress } from "./press-limits";

// A press on a button that gives a role: whoever has the role loses it, and
// whoever doesn't gets it. The answer is only for them.

const ANSWERS = {
  double: "One press is enough. Wait a few seconds if you want to change it again.",
  too_many: "That's a lot of presses. Try again in a minute.",
  old_button: "This button is out of date and does nothing any more.",
  from_twitch: "This role stands for something on Twitch, so a button can't give it or take it off.",
  not_allowed: "The bot can't change this role right now. Let the people who run this server know.",
  failed: "That didn't work. Look at your roles, then try again in a minute.",
} as const;

const given = (roleId: string) => `You have the <@&${roleId}> role now. Press the button again to take it off.`;
const taken = (roleId: string) => `The <@&${roleId}> role is off. Press the button again to get it back.`;

export const isRoleButton = (customId: string): boolean => parseRoleButtonId(customId) !== null;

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

/** `liveRoleId` is the role the streamer gets while live, from the server's settings. */
export async function handleRoleButton(interaction: ButtonInteraction, liveRoleId: string | null): Promise<void> {
  const button = parseRoleButtonId(interaction.customId);
  if (!button) return;
  // The bot lost sight of the server for a moment, as in an outage at Discord.
  if (!interaction.inCachedGuild()) {
    await interaction.reply({ content: ANSWERS.failed, flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }
  const press = { guildId: interaction.guildId, userId: interaction.user.id, roleId: button.roleId };

  const started = startPress(press);
  if (typeof started === "string") {
    // It may have been answered by the other copy already.
    await interaction.reply({ content: ANSWERS[started], flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  try {
    if (!(await claim(interaction))) return;
    const answer = await toggle(interaction, button, liveRoleId).catch((error: unknown) => {
      reportError(error, "discord-bot role-buttons: press", { guildId: press.guildId });
      return ANSWERS.failed;
    });
    // The answer may have expired by now, and the role is what counts.
    await interaction.editReply({ content: answer, allowedMentions: { parse: [] } }).catch(() => {});
  } finally {
    started();
  }
}

async function toggle(
  interaction: ButtonInteraction<"cached">,
  button: { buttonId: string; roleId: string },
  liveRoleId: string | null,
): Promise<string> {
  const { guild, member } = interaction;
  const { roleId } = button;
  if (!(await isInDesign(guild.id, button))) return ANSWERS.old_button;

  // Discord sends the member along with the press, so these are their roles at that moment.
  const change = member.roles.cache.has(roleId) ? "take" : "give";
  const outcome = await changeRole(member, roleId, change, { reason: "Pressed a role button", liveRoleId });
  if (outcome === "left") return ANSWERS.failed;
  if (outcome !== "done") return refused(guild.id, roleId, outcome);

  await problemsOver({ guildId: guild.id, feature: "messages", subjectId: roleId }, ROLE_PROBLEMS);
  return change === "give" ? given(roleId) : taken(roleId);
}

async function refused(guildId: string, roleId: string, problem: OpenRoleProblem): Promise<string> {
  await showProblem({ guildId, feature: "messages", subjectId: roleId }, problem);
  return problem === "role_from_twitch" ? ANSWERS.from_twitch : ANSWERS.not_allowed;
}
