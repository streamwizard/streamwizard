import type { AnySelectMenuInteraction, ButtonInteraction, ModalSubmitInteraction } from "discord.js";
import { reportError } from "@repo/sentry";
import { FEATURES } from "@/modules/features";
import type { ServerAccess } from "@/modules/servers/access";
import { worksIn, type ComponentRoute } from "@/modules/servers/feature";
import { NOT_HERE, tell, TRY_AGAIN } from "./answers";

export type ComponentInteraction = ButtonInteraction | AnySelectMenuInteraction | ModalSubmitInteraction;

function handlerFor(route: ComponentRoute, interaction: ComponentInteraction): (() => Promise<void>) | null {
  if (interaction.isButton()) return route.button ? () => route.button!(interaction) : null;
  if (interaction.isModalSubmit()) return route.form ? () => route.form!(interaction) : null;
  return route.menu ? () => route.menu!(interaction) : null;
}

/** Runs the feature a button, menu or form belongs to. `access` is null in a DM. */
export async function handleComponent(interaction: ComponentInteraction, access: ServerAccess | null): Promise<void> {
  const { customId } = interaction;
  for (const feature of FEATURES) {
    const route = feature.components?.find((candidate) => candidate.matches(customId));
    const handle = route && handlerFor(route, interaction);
    if (!handle) continue;

    if (access && !worksIn(feature, access, route.finishes?.(customId))) return tell(interaction, NOT_HERE);
    try {
      return await handle();
    } catch (error) {
      reportError(error, "discord-bot interactions: component", { feature: feature.name, guildId: interaction.guildId });
      return tell(interaction, TRY_AGAIN);
    }
  }

  // In our own server and in a DM a command can be waiting for this one itself, like /privacy.
  if (access && access.kind !== "own") await tell(interaction, NOT_HERE);
}
