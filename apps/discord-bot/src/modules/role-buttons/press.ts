import type { ButtonInteraction } from "discord.js";
import { parseRoleButtonId } from "@repo/discord-message";
import { changeRole } from "@/modules/roles/change-role";
import type { OpenRoleProblem } from "@/modules/roles/open-role";
import { problemsOver, showProblem, ROLE_PROBLEMS } from "@/modules/welcome/problems";
import { answerPress, PRESS_FAILED } from "./answer-press";
import { isInDesign } from "./designs";

// A press on a button that gives a role: whoever has the role loses it, and
// whoever doesn't gets it. The answer is only for them.

const ANSWERS = {
  old_button: "This button is out of date and does nothing any more.",
  from_twitch: "This role stands for something on Twitch, so a button can't give it or take it off.",
  not_allowed: "The bot can't change this role right now. Let the people who run this server know.",
} as const;

const given = (roleId: string) => `You have the <@&${roleId}> role now. Press the button again to take it off.`;
const taken = (roleId: string) => `The <@&${roleId}> role is off. Press the button again to get it back.`;

export const isRoleButton = (customId: string): boolean => parseRoleButtonId(customId) !== null;

/** `liveRoleId` is the role the streamer gets while live, from the server's settings. */
export async function handleRoleButton(interaction: ButtonInteraction, liveRoleId: string | null): Promise<void> {
  const button = parseRoleButtonId(interaction.customId);
  if (button) await answerPress(interaction, button.roleId, (press) => toggle(press, button, liveRoleId));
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
  if (outcome === "left") return PRESS_FAILED;
  if (outcome !== "done") return refused(guild.id, roleId, outcome);

  await problemsOver({ guildId: guild.id, feature: "messages", subjectId: roleId }, ROLE_PROBLEMS);
  return change === "give" ? given(roleId) : taken(roleId);
}

async function refused(guildId: string, roleId: string, problem: OpenRoleProblem): Promise<string> {
  await showProblem({ guildId, feature: "messages", subjectId: roleId }, problem);
  return problem === "role_from_twitch" ? ANSWERS.from_twitch : ANSWERS.not_allowed;
}
