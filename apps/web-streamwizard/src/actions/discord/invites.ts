"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { validateWelcome, withText } from "@repo/discord-message/welcome";
import { type InviteExtras, listInviteExtras, saveInviteExtras } from "@repo/supabase/queries/discord/servers/invite-extras";
import { type DiscordInviteLink, getInviteLink, nameInviteLink } from "@repo/supabase/queries/discord/servers/invites";
import { readDiscordLimitError } from "@repo/supabase/queries/discord/servers/limits";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { ActionError } from "@/lib/action-error";
import { linksFull } from "@/lib/discord/invites/extras";
import { discordServerPath } from "@/lib/discord/pages";
import { savedWelcome } from "@/lib/discord/welcome/message";
import { discordInviteSchema, discordNewInviteSchema } from "@/schemas/discord/invites";
import { makeInviteLink } from "@/server/discord/invites/make-link";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import type { ActiveServer } from "@/server/discord/servers/page";
import { countSend } from "@/server/discord/servers/send-limit";
import { checkNewcomerRole } from "@/server/discord/welcome/newcomer-role";

const NOT_IN_LIST = "That link isn't in our list any more. Reload the page to see the ones that are.";

/** What a link does, checked against the link and the join message. */
async function checkExtras(active: ActiveServer, link: DiscordInviteLink, wanted: InviteExtras, saved: InviteExtras | undefined): Promise<void> {
  if (link.source === "voice") throw new ActionError("This link belongs to somebody's own voice channel, so it can't have a role or a text.");
  if (link.gone_at !== null) throw new ActionError("This link doesn't work any more, so nobody new joins with it. Reload the page to see the ones that do.");
  if (wanted.roleId && wanted.roleId !== saved?.roleId) await checkNewcomerRole(active, wanted.roleId);
  if (wanted.welcomeText && wanted.welcomeText !== saved?.welcomeText) {
    const message = withText(savedWelcome(active.settings.welcome_message), wanted.welcomeText);
    const [issue] = validateWelcome(message, active.server.name);
    if (issue) throw new ActionError(issue.message);
  }
}

/** Says of which links there are too many. */
async function saveExtras(guildId: string, wanted: InviteExtras): Promise<void> {
  try {
    await saveInviteExtras(supabaseAdmin, guildId, wanted);
  } catch (error) {
    const full = readDiscordLimitError(error);
    throw full ? new ActionError(linksFull(full.allowed)) : error;
  }
}

/**
 * Saves what the streamer calls an invite link, which Discord doesn't show, and
 * what whoever joins with it gets: a role, and a text of its own in the join message.
 */
export async function saveDiscordInvite(input: z.input<typeof discordInviteSchema>): Promise<DiscordActionResult<{ botKnows: boolean }>> {
  return discordServerAction(
    input,
    { schema: discordInviteSchema, tag: "discord.invite-save", failed: "Couldn't save all of it. Reload the page to see what is saved, and try again." },
    async (active, { guildId, code, name, roleId, welcomeText }) => {
      const [link, extras] = await Promise.all([getInviteLink(supabaseAdmin, guildId, code), listInviteExtras(supabaseAdmin, guildId)]);
      if (!link) throw new ActionError(NOT_IN_LIST);
      const saved = extras.find((one) => one.code === code);
      const wanted = { code, roleId, welcomeText: welcomeText || null };
      const newRole = wanted.roleId !== (saved?.roleId ?? null);
      const isChanged = newRole || wanted.welcomeText !== (saved?.welcomeText ?? null);

      if (isChanged) {
        await checkExtras(active, link, wanted, saved);
        await saveExtras(guildId, wanted);
      }
      if (!(await nameInviteLink(supabaseAdmin, guildId, code, name || null))) throw new ActionError(NOT_IN_LIST);
      // It was about the old role. The bot checks the new one right after this.
      if (newRole) await clearProblems(supabaseAdmin, { guildId, feature: "invites", subjectId: code });
      const botKnows = !isChanged || (await discordBot.refreshServer(guildId, {})).ok;
      revalidatePath(discordServerPath(guildId), "layout");
      return { botKnows };
    },
  );
}

/** Makes a new invite link in Discord with a name, to share in one place and see what it brings in. */
export async function createDiscordInviteLink(
  input: z.input<typeof discordNewInviteSchema>,
): Promise<DiscordActionResult<{ code: string; named: boolean }>> {
  return discordServerAction(
    input,
    {
      schema: discordNewInviteSchema,
      tag: "discord.invite-create",
      failed: "That didn't work, and the link may or may not be made. Reload the page to see if it's there before you try again.",
    },
    async ({ server, settings }, { guildId, channelId, name }) => {
      if (!settings.invites_enabled) {
        throw new ActionError("Switch on the counting first. Without it, nobody who joins with this link is counted.");
      }
      countSend(guildId);
      const made = await makeInviteLink(server, { channelId, name });
      revalidatePath(discordServerPath(guildId), "layout");
      return made;
    },
  );
}
