import { DiscordRateLimitError } from "@repo/discord-api";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import {
  markInviteLinkGone,
  recordInviteCrowd,
  recordInviteJoin,
  recordInviteLeave,
  saveInviteLink,
  saveInviteSnapshot,
} from "@repo/supabase/queries/discord/servers/invites";
import { type Guild, PermissionFlagsBits, Status } from "discord.js";
import { client } from "@/lib/discord-client";
import { getServerAccess, mayFinish, mayStart } from "@/modules/servers/access";
import type { Link, Links } from "./link-uses";
import { linkDecided } from "./member-link";
import { listLinks } from "./list-links";
import { setInviteProblems } from "./problems";
import { createInviteTracker } from "./tracker";

/** Discord lets people into these without a link: from its directory, or from the hub of a school. */
const OPEN_WITHOUT_LINK = ["DISCOVERABLE", "LINKED_TO_HUB"];

const findGuild = (guildId: string): Guild | undefined => client.guilds.cache.get(guildId);

/**
 * Whether a link that went off the list was most likely used up. Not when its
 * channel went (the links go with it), when the bot isn't told about links that
 * people delete by hand, or when somebody who joined can easily have come in
 * without a link at all.
 */
function tellsLastUse(guildId: string, channelId: string): boolean {
  const guild = findGuild(guildId);
  const channel = guild?.channels.cache.get(channelId);
  if (!guild?.members.me || !channel || guild.features.some((feature) => OPEN_WITHOUT_LINK.includes(feature))) return false;
  return channel.permissionsFor(guild.members.me).has(PermissionFlagsBits.ManageChannels);
}

async function showAccess(guildId: string, canCount: boolean): Promise<void> {
  if (!canCount) return setInviteProblems(guildId, ["missing_manage_server"]);
  const mayManageChannels = findGuild(guildId)?.members.me?.permissions.has(PermissionFlagsBits.ManageChannels) ?? true;
  await setInviteProblems(guildId, mayManageChannels ? [] : ["missing_manage_channels"]);
}

async function saveList(guildId: string, links: Links, askedAt: Date): Promise<void> {
  const all = [...links.values()];
  const vanity = all.find((link) => link.vanity);
  await saveInviteSnapshot(supabase, guildId, {
    invites: all.filter((link) => !link.vanity),
    vanity: vanity ? { code: vanity.code, uses: vanity.uses } : null,
    askedAt,
  });
}

/** The server's own address has no details of its own: it is saved with the next whole list. */
async function saveLink(guildId: string, link: Link, source?: "voice"): Promise<void> {
  if (!link.vanity) await saveInviteLink(supabase, guildId, link, source && { source });
}

// Discord or the database being away shows with every join.
const mayReport = createReportThrottle({ intervalMs: 60 * 60_000 });

/** The one that runs in the bot. The listeners in events/invites tell it what happens. */
export const inviteTracker = createInviteTracker({
  isOn: async (guildId) => mayStart(await getServerAccess(guildId), "invites"),
  isConnected(guildId) {
    const guild = findGuild(guildId);
    // Gone altogether isn't an outage: listLinks says so.
    return !guild || (guild.available && guild.shard.status === Status.Ready);
  },
  async listLinks(guildId) {
    const guild = findGuild(guildId);
    return guild ? listLinks(guild) : "not_in_server";
  },
  tellsLastUse,
  showAccess,
  saveList,
  saveLink,
  linkGone: (guildId, code, at) => markInviteLinkGone(supabase, guildId, code, at),
  onDecided: linkDecided,
  async saveJoin(guildId, { discordUserId, joinedAt, leftAt, code, sameMoment }) {
    await recordInviteJoin(supabase, { guildId, discordUserId, joinedAt, code, sameMoment });
    if (!leftAt) return;
    // It is this join they left again, also when our clock is a bit behind Discord's.
    const at = leftAt > joinedAt ? leftAt : new Date(joinedAt.getTime() + 1);
    await recordInviteLeave(supabase, guildId, discordUserId, at);
  },
  async saveCrowd(guildId, crowd) {
    await recordInviteCrowd(supabase, guildId, crowd);
  },
  async saveLeave(guildId, discordUserId, at) {
    const access = await getServerAccess(guildId);
    if (access.kind === "own" || !mayFinish(access)) return;
    await recordInviteLeave(supabase, guildId, discordUserId, at);
  },
  retryAfter: (error) => (error instanceof DiscordRateLimitError ? error.retryAfterSeconds * 1000 : 0),
  onError(error, guildId) {
    if (mayReport(errorFingerprint(error))) reportError(error, "discord-bot invites: tracker", { guildId });
  },
  now: Date.now,
  sleep: (ms) => Bun.sleep(ms),
});
