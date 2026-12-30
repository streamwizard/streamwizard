import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { supabase } from "@repo/supabase";
import { listInviteExtras, type SavedInviteExtras } from "@repo/supabase/queries/discord/servers/invite-extras";
import { TtlCache } from "@repo/ttl-cache";
import type { GuildMember } from "discord.js";
import { getServerAccess, mayStart } from "@/modules/servers/access";
import { inviteCodeOf } from "./member-link";

// What an invite link does for whoever joins through it: a role, or its own
// text in the join message. Without a link that is known for certain nothing
// happens: never a guess.

type LinkExtras = ReadonlyMap<string, SavedInviteExtras>;

const saved = new TtlCache<LinkExtras>({ ttlMs: 60_000 });

/** After a save on the dashboard. */
export const forgetLinkExtras = (guildId: string): void => saved.delete(guildId);

/** By the code of the link. Also links that are gone: one for one person is, as soon as they are in. Empty while the invite tracker is off. */
export async function readLinkExtras(guildId: string): Promise<LinkExtras> {
  if (!mayStart(await getServerAccess(guildId), "invites")) return new Map();
  const load = async () => new Map((await listInviteExtras(supabase, guildId)).map((extras) => [extras.code, extras]));
  return (await saved.fetch(guildId, load)) ?? new Map();
}

/** What the link of this member does. Null at once when no link of the server does this, so nobody waits for nothing. */
async function whatLinkDoes(member: GuildMember, what: "roleId" | "welcomeText", waitMs: number): Promise<SavedInviteExtras | null> {
  const { guild, id: discordUserId, joinedAt } = member;
  const extras = await readLinkExtras(guild.id);
  if (!joinedAt || ![...extras.values()].some((one) => one[what] !== null)) return null;
  const code = await inviteCodeOf({ guildId: guild.id, discordUserId, joinedAt }, waitMs);
  return (code !== null && extras.get(code)) || null;
}

/** Longer than the tracker ever takes. */
const ROLE_WAIT_MS = 90_000;
/** A welcome that comes later than this is no welcome any more. */
const TEXT_WAIT_MS = 10_000;

/** The role that comes with the link of this member. It can take a minute. Throws when it can't be read now. */
export async function linkRoleOf(member: GuildMember): Promise<{ code: string; name: string | null; roleId: string } | null> {
  const extras = await whatLinkDoes(member, "roleId", ROLE_WAIT_MS);
  return extras?.roleId ? { code: extras.code, name: extras.name, roleId: extras.roleId } : null;
}

// The database being away shows with every join.
const mayReport = createReportThrottle({ intervalMs: 60 * 60_000 });

/** The text that comes with the link of this member, or null for the usual one. Takes ten seconds at most and never throws: they get their welcome anyway. */
export async function linkTextOf(member: GuildMember): Promise<string | null> {
  try {
    return (await whatLinkDoes(member, "welcomeText", TEXT_WAIT_MS))?.welcomeText ?? null;
  } catch (error) {
    if (mayReport(errorFingerprint(error))) reportError(error, "discord-bot invites: text of a link", { guildId: member.guild.id });
    return null;
  }
}

/** What still has to be done for people whose link only just became clear. */
const busy = new Set<Promise<unknown>>();

/** Lets the bot finish this before it stops. */
export function finishBeforeStop<T>(work: Promise<T>): Promise<T> {
  busy.add(work);
  const done = () => void busy.delete(work);
  work.then(done, done);
  return work;
}

export const lastArrivalsDone = async (): Promise<void> => void (await Promise.allSettled(busy));
