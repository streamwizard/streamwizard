import type { Client, Guild } from "discord.js";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { deleteBirthday } from "@repo/supabase/queries/discord/servers/birthdays";
import { forgetDepartedMembers } from "@repo/supabase/queries/discord/servers/member-numbers";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { eraseMemberActivity } from "@/lib/activity/member-privacy";
import { hasMemberNumbers, memberIsGone } from "@/modules/analytics/departed";
import { dropMemberList, readEverybody } from "@/modules/members/member-list";
import { isOwnServer, readServerAccess } from "@/modules/servers/access";

// What we counted about somebody goes when they leave, in every server, and so
// does their birthday. Whoever
// said no with /privacy stays on that list, so they aren't counted when they
// come back.
//
// Somebody who left while the bot was away is never told to it. In a streamer's
// server modules/invites/missed-leaves.ts finds them. Our own server isn't one
// of those, so it is compared with its member list here: when the bot starts,
// and then every few hours, which also catches a leave that couldn't be saved.

const INTERVAL_MS = 6 * 60 * 60_000;

/** Somebody left. */
export async function forgetLeaver(guildId: string, userId: string): Promise<void> {
  const access = await readServerAccess(guildId);
  // Also while birthdays are off: what somebody filled in is still there then.
  if (access?.kind === "active" || access?.kind === "ended") {
    await deleteBirthday(supabase, guildId, userId).catch((error) => reportError(error, "discord-bot privacy: birthday of who left", { guildId }));
  }
  if (hasMemberNumbers(access)) return memberIsGone(guildId, userId);
  if (access?.kind !== "own") return;
  await eraseMemberActivity(guildId, userId, { optOut: false }).catch((error) => reportError(error, "discord-bot privacy: erase who left", { guildId }));
}

/** Everybody who isn't in our own server any more. Throws when Discord's list can't be right: then nothing is deleted. */
async function forgetMissedLeavers(guild: Guild): Promise<void> {
  // Another feature may have read it before the leave we are looking for.
  dropMemberList(guild);
  await forgetDepartedMembers(supabase, guild.id, (await readEverybody(guild)).memberIds);
}

/** Compares every server that is our own. That is one, and on a developer's machine it can be more. */
export async function checkOwnServer(client: Client<true>): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    if (!guild.available || !(await isOwnServer(guild.id))) continue;
    try {
      await forgetMissedLeavers(guild);
    } catch (error) {
      reportError(error, "discord-bot privacy: missed leaves", { guildId: guild.id });
    }
  }
}

let loop: WorkLoop | null = null;

/** Once the bot is connected. A second call does nothing. */
export function startLeaverChecks(client: Client<true>): void {
  loop ??= startWorkLoop({
    intervalMs: INTERVAL_MS,
    pass: () => checkOwnServer(client),
    onError: (error) => reportError(error, "discord-bot privacy: leaver checks"),
  });
}

export async function stopLeaverChecks(): Promise<void> {
  await loop?.stop();
  loop = null;
}
