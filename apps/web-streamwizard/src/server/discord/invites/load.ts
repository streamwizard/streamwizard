import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listInviteExtras } from "@repo/supabase/queries/discord/servers/invite-extras";
import { getInviteStats, listInviteLinks } from "@repo/supabase/queries/discord/servers/invites";
import type { DiscordServerState } from "@repo/supabase/queries/discord/servers/servers";
import type { LinkSetup } from "@/lib/discord/invites/extras";
import { type InviteOverview, inviteOverview } from "@/lib/discord/invites/overview";
import { type InviteRange, rangeStart } from "@/lib/discord/invites/ranges";
import { readInviterNames } from "./inviters";
import { linkSetup } from "./setup";

export interface LoadedInvites extends InviteOverview {
  /** What the people who made the links are called, by Discord id. Comes later, and never rejects. */
  inviters: Promise<Map<string, string>>;
  setup: LinkSetup;
}

/** The links of a server and what they brought in since the start of the range. */
export async function loadInvites(
  { server, settings, limits }: DiscordServerState,
  range: InviteRange,
  { mayList }: { mayList: boolean },
): Promise<LoadedInvites> {
  const guildId = server.guild_id;
  const [links, stats, extras] = await Promise.all([
    listInviteLinks(supabaseAdmin, guildId),
    getInviteStats(supabaseAdmin, guildId, rangeStart(range)),
    listInviteExtras(supabaseAdmin, guildId),
  ]);
  const overview = inviteOverview(links, stats, extras);
  const shown = [...overview.ranked, ...overview.waiting, ...overview.quiet];
  const people = shown.flatMap(({ kind, inviterId }) => (kind === "link" && inviterId ? [inviterId] : []));
  return {
    ...overview,
    inviters: readInviterNames(guildId, people, { mayList }),
    setup: linkSetup(extras, { settings, serverName: server.name, allowed: limits.max_invite_extras }),
  };
}
