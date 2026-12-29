import type { ButtonInteraction } from "discord.js";
import { parseRoleButtonId } from "@repo/discord-message";
import { answerPress, cameOff, PRESS_FAILED } from "./answer-press";
import { findInDesign } from "./designs";
import { inTurn } from "./in-turn";
import { changeAndShow, swapRoles } from "./swap-roles";

// A press on a button that gives a role: whoever has the role loses it, and
// whoever doesn't gets it. In a row where somebody can have only one, the one
// they had comes off. The answer is only for them.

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
  { guild, member }: ButtonInteraction<"cached">,
  { buttonId, roleId }: { buttonId: string; roleId: string },
  liveRoleId: string | null,
): Promise<string> {
  const [button] = await findInDesign(guild.id, buttonId, [roleId]);
  if (!button) return ANSWERS.old_button;
  const why = { reason: "Pressed a role button", liveRoleId };

  return inTurn(member, async (before) => {
    const change = before.has(roleId) ? "take" : "give";
    const outcome = await changeAndShow(member, roleId, change, why);
    if (outcome === "left") return PRESS_FAILED;
    if (outcome !== "done") return outcome === "role_from_twitch" ? ANSWERS.from_twitch : ANSWERS.not_allowed;
    if (change === "take") return taken(roleId);

    // Only now that they have the new one: failing halfway leaves two roles, not none.
    const old = button.insteadOf.filter((other) => before.has(other));
    const { taken: off, failed } = await swapRoles(member, { give: [], take: old, onlyOne: true }, why);
    return [
      given(roleId),
      ...cameOff(off),
      ...failed.map(
        (other) => `The bot couldn't take the <@&${other}> role off. Let the people who run this server know.`,
      ),
    ].join("\n");
  });
}
