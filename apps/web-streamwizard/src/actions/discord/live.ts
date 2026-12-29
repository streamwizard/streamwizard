"use server";

import { refresh } from "next/cache";
import { isSnowflake } from "@repo/schemas/ids";
import { tryAuthContext } from "@/lib/auth";
import type { DiscordServerChoices, DiscordServerRef } from "@/lib/workflows/discord-choices";
import { loadStepProducts } from "@/lib/workflows/limits";
import { lookAtServer } from "@/server/workflows/discord-lists";
import { loadDiscordOptions } from "@/server/workflows/discord-options";

/**
 * Asks Discord what is in a server now, and draws the page they are on again
 * with it. An action and not router.refresh(): the page is then drawn by the
 * process that just asked, so it can't show the list another one remembers.
 */
export async function showDiscordServerNow(guildId: string): Promise<void> {
  const auth = await tryAuthContext();
  if (!auth || !isSnowflake(guildId)) return;
  await lookAtServer(auth.user.id, guildId, { live: true });
  refresh();
}

/** The same for the workflow builder, only the lists: its page also asks Twitch, which has nothing to do with it. Null when we couldn't look. */
export async function readDiscordChoicesNow(): Promise<{ servers: DiscordServerRef[]; choices: DiscordServerChoices[] } | null> {
  const auth = await tryAuthContext();
  if (!auth) return null;
  const { servers, choices } = await loadDiscordOptions(auth.user.id, await loadStepProducts(auth.user.id), { live: true });
  return servers && { servers, choices: await choices };
}
