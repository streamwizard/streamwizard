import type { StringSelectMenuInteraction } from "discord.js";
import { parseRoleMenuId } from "@repo/discord-message";
import { answerPress, cameOff, mentions } from "./answer-press";
import { findInDesign } from "./designs";
import { inTurn } from "./in-turn";
import { swapRoles, type SwapResult } from "./swap-roles";

// A choice in a dropdown with roles. Somebody gets what they picked, and what
// else is in that dropdown comes off. Discord shows everybody the same
// dropdown with nothing picked, so the answer says what they have now.

const OLD_MENU = "This list is out of date and does nothing any more.";

export const isRoleMenu = (customId: string): boolean => parseRoleMenuId(customId) !== null;

/** `liveRoleId` is the role the streamer gets while live, from the server's settings. */
export async function handleRoleMenu(
  interaction: StringSelectMenuInteraction,
  liveRoleId: string | null,
): Promise<void> {
  const menu = parseRoleMenuId(interaction.customId);
  if (menu) await answerPress(interaction, null, (choice) => change(choice, menu.menuId, liveRoleId));
}

async function change(
  choice: StringSelectMenuInteraction<"cached">,
  menuId: string,
  liveRoleId: string | null,
): Promise<string> {
  const { guild, member, component, values } = choice;
  // What they could see in it. Of that, only what a design still has counts.
  const found = await findInDesign(
    guild.id,
    menuId,
    component.options.map(({ value }) => value),
  );
  const roleIds = found.map(({ roleId }) => roleId);
  if (roleIds.length === 0 || values.some((value) => !roleIds.includes(value))) return OLD_MENU;

  return inTurn(member, async (before) => {
    const onlyOne = "max_values" in component ? component.max_values === 1 : component.maxValues === 1;
    const give = values.filter((roleId) => !before.has(roleId));
    const take = roleIds.filter((roleId) => before.has(roleId) && !values.includes(roleId));
    const result = await swapRoles(member, { give, take, onlyOne }, { reason: "Picked from a role list", liveRoleId });
    const has = roleIds.filter(
      (roleId) => (before.has(roleId) || result.given.includes(roleId)) && !result.taken.includes(roleId),
    );
    return describe(has, result, onlyOne);
  });
}

function describe(has: string[], { taken, failed }: SwapResult, onlyOne: boolean): string {
  return [
    has.length > 0 ? `You have now: ${mentions(has)}.` : "You have none of these roles now.",
    ...cameOff(taken),
    ...(failed.length > 0
      ? [`The bot can't change ${mentions(failed)} right now. Let the people who run this server know.`]
      : []),
    ...(taken.length > 0 && !onlyOne ? ["Pick everything you want at once: what you don't pick comes off."] : []),
    ...(has.length > 0 && taken.length === 0 ? ["Want one off again? Open the list and unpick it."] : []),
  ].join("\n");
}
