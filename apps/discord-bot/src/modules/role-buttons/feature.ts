import type { AnySelectMenuInteraction, ButtonInteraction } from "discord.js";
import { getServerAccess } from "@/modules/servers/access";
import type { BotFeature } from "@/modules/servers/feature";
import { checkRoleButtons } from "./check-buttons";
import { forgetServerButtons } from "./designs";
import { forgetTakenRoles } from "@/modules/roles/open-role";
import { handleRoleMenu, isRoleMenu } from "./pick";
import { handleRoleButton, isRoleButton } from "./press";

async function press(interaction: ButtonInteraction): Promise<void> {
  const access = interaction.guildId ? await getServerAccess(interaction.guildId) : null;
  if (access?.kind === "active") await handleRoleButton(interaction, access.server.settings.live_role_id);
}

async function pick(interaction: AnySelectMenuInteraction): Promise<void> {
  const access = interaction.guildId ? await getServerAccess(interaction.guildId) : null;
  if (access?.kind === "active" && interaction.isStringSelectMenu())
    await handleRoleMenu(interaction, access.server.settings.live_role_id);
}

/** Buttons and dropdowns that give a role. Without a switch: they work while they are in a design. */
export const roleButtonsFeature: BotFeature = {
  name: "role buttons",
  inOwnServer: false,
  inStreamerServers: "always",
  components: [
    { matches: isRoleButton, button: press },
    { matches: isRoleMenu, menu: pick },
  ],
  forget(guildId) {
    forgetServerButtons(guildId);
    forgetTakenRoles(guildId);
  },
  async update(guild) {
    const access = await getServerAccess(guild.id);
    if (access.kind === "active") await checkRoleButtons(guild, access.server.settings.live_role_id);
  },
};
