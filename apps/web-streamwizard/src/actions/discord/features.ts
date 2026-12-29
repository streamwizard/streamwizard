"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { switchColumn } from "@repo/supabase/queries/discord/servers/settings";
import { ActionError } from "@/lib/action-error";
import { findFeature } from "@/lib/discord/features";
import { discordServerPath } from "@/lib/discord/pages";
import { discordFeatureSchema } from "@/schemas/discord";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { whyNotOn } from "@/server/discord/servers/missing";
import { saveDiscordSettings } from "@/server/discord/servers/save-settings";

/** Switches a feature of a server on or off. */
export async function setDiscordFeature(
  input: z.input<typeof discordFeatureSchema>,
): Promise<DiscordActionResult<{ botKnows: boolean }>> {
  return discordServerAction(
    input,
    { schema: discordFeatureSchema, tag: "discord.feature", failed: "Couldn't save that switch. Try again in a minute." },
    async ({ settings }, { guildId, feature: key, enabled }) => {
      const feature = findFeature(key);
      if (!feature) throw new ActionError("That isn't something you can switch yet. Reload the page and try again.");
      const missing = enabled ? await whyNotOn(feature, settings) : null;
      if (missing) throw new ActionError(missing);

      const { botKnows } = await saveDiscordSettings(settings, { [switchColumn(key)]: enabled });
      // Its own page shows the switch too.
      revalidatePath(discordServerPath(guildId), "layout");
      return { botKnows };
    },
  );
}
