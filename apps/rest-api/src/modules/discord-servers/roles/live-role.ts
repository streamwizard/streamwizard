import { supabase } from "@repo/supabase";
import { getDiscordUserIdForUser } from "@repo/supabase/queries/discord/discord";
import {
  endRoleGrantsById,
  listOpenLiveRoleGrants,
  type OpenLiveRoleGrant,
} from "@repo/supabase/queries/discord/servers/live-role-grants";
import { requestLiveRole } from "@repo/supabase/queries/discord/servers/role-grants";
import { type ActiveDiscordServer, listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { getLiveBroadcasters, getLiveStream } from "@repo/supabase/queries/stream/live-status";
import { retry } from "@/lib/retry";
import { eachApart } from "@/modules/discord-servers/each-apart";
import { problemsOver, showProblem } from "@/modules/discord-servers/roles/problems";

// The live role in a streamer's own Discord servers: they have it while they
// stream. This only asks for the role and ends it, in the database; grant-worker.ts
// puts it on and takes it off. Not the live role of StreamWizard's own server,
// which is in modules/discord-live.
//
// Who is live is what broadcaster_live_status says: call the start hook once
// that is written, or the repair takes the role back. Both hooks throw when the
// database can't be asked: hand them to backgroundWork.run(). What they miss,
// repairLiveRoles() puts right within a minute.

interface Channel {
  broadcasterId: string;
  /** The account whose channel it is. Left out: found through the channel, which reads every server with a live role. */
  userId?: string;
}

export interface LiveRoleStreamStart extends Channel {
  streamId: string;
  startedAt: Date;
}

export interface LiveRoleStreamEnd extends Channel {
  /** Null when nobody knows which stream it was: the next repair then sees that the channel isn't live. */
  streamId: string | null;
  endedAt: Date;
}

/** Waits between tries, before it is left to the repair. */
const RETRY_DELAYS_MS = [1_000, 5_000];
const CONTEXT = "discord-servers.live-role";

const guildOf = ({ server }: ActiveDiscordServer): string => server.guild_id;

/** A stream starts: its streamer gets the live role in each of their servers that has it on. */
export async function liveRoleOnStreamStart(
  { broadcasterId, userId, streamId }: LiveRoleStreamStart,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<void> {
  const servers = await retry(() => listActiveServers(supabase, { feature: "live_role", userId }), delays);
  const own = servers.filter((active) => active.broadcasterId === broadcasterId);
  if (own.length === 0) return;
  const grants = await retry(() => listOpenLiveRoleGrants(supabase), delays);
  await eachApart(own, guildOf, { context: CONTEXT }, (active) => giveLiveRole(active, streamId, grants));
}

/** A stream ended: the role it was given for comes off, also in a server where the switch went off or that ended. */
export async function liveRoleOnStreamEnd(
  { streamId }: LiveRoleStreamEnd,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<void> {
  if (!streamId) return;
  await retry(async () => {
    const grants = await listOpenLiveRoleGrants(supabase);
    await endGrants(grants.filter((grant) => grant.streamId === streamId));
  }, delays);
}

/**
 * Makes the live roles match who is live now and what each server has chosen:
 * a stream that was running when the switch went on, another role picked during
 * a stream, a server that ended, a start or an end nobody saw. Quiet when
 * everything matches.
 */
export async function repairLiveRoles(signal: AbortSignal): Promise<void> {
  // First what is given, then who is live: a role that is asked for in between
  // isn't in the list, so it can't be ended for a stream this doesn't know yet.
  const grants = await listOpenLiveRoleGrants(supabase);
  const servers = await listActiveServers(supabase, { feature: "live_role" });
  const live = new Map((await getLiveBroadcasters(supabase)).map((row) => [row.broadcaster_id, row.stream_id]));

  const offline = new Map<string, ActiveDiscordServer>();
  const atWork = new Set<string>();
  await eachApart(servers, guildOf, { context: CONTEXT, signal }, async (active) => {
    const streamId = active.broadcasterId === null ? undefined : live.get(active.broadcasterId);
    if (streamId) {
      atWork.add(guildOf(active));
      await giveLiveRole(active, streamId, grants);
    } else {
      offline.set(guildOf(active), active);
      await checkSetup(active);
    }
  });
  if (signal.aborted) return;

  const over = grants.filter((grant) => !atWork.has(grant.guildId));
  const stillLive = await Promise.all(over.map((grant) => isStillLive(offline.get(grant.guildId), grant)));
  await endGrants(over.filter((_, index) => !stillLive[index]));
}

/** Asked again for this one channel before its role goes. False also for a server where the live role no longer runs. */
async function isStillLive(active: ActiveDiscordServer | undefined, grant: OpenLiveRoleGrant): Promise<boolean> {
  if (!active?.broadcasterId) return false;
  const stream = await getLiveStream(supabase, active.broadcasterId);
  return stream?.streamId === grant.streamId;
}

async function giveLiveRole(active: ActiveDiscordServer, streamId: string, grants: OpenLiveRoleGrant[]): Promise<void> {
  const guildId = active.server.guild_id;
  const roleId = await checkSetup(active);
  const isWanted = (grant: OpenLiveRoleGrant) => grant.streamId === streamId && grant.roleId === roleId;

  const open = grants.filter((grant) => grant.guildId === guildId);
  if (roleId && !open.some(isWanted)) {
    const discordUserId = await findStreamer(active);
    if (discordUserId) await requestLiveRole(supabase, { guildId, streamId, discordUserId, roleId });
  }
  // Only after asking: a role that was on for the stream before stays on.
  await endGrants(open.filter((grant) => !isWanted(grant)));
}

/** The account that added the bot is mostly the streamer, but a moderator can have done it. */
const findStreamer = async ({ server }: ActiveDiscordServer): Promise<string | null> =>
  (await getDiscordUserIdForUser(supabase, server.user_id)) ?? server.added_by_discord_user_id;

const SETUP_PROBLEMS = ["no_role_chosen", "no_discord_account", "twitch_not_connected"] as const;

async function findSetupProblem(active: ActiveDiscordServer): Promise<(typeof SETUP_PROBLEMS)[number] | null> {
  if (!active.settings.live_role_id) return "no_role_chosen";
  if (!active.server.added_by_discord_user_id && !(await findStreamer(active))) return "no_discord_account";
  return active.broadcasterId ? null : "twitch_not_connected";
}

/** The role to give, or null with the problem on the dashboard. Also while nobody streams, so there is time to put it right. */
async function checkSetup(active: ActiveDiscordServer): Promise<string | null> {
  const place = { guildId: active.server.guild_id, feature: "live_role" } as const;
  const problem = await findSetupProblem(active);
  if (problem) await showProblem(place, problem);
  await problemsOver(
    place,
    SETUP_PROBLEMS.filter((code) => code !== problem),
  );
  return problem ? null : active.settings.live_role_id;
}

const endGrants = (grants: OpenLiveRoleGrant[]): Promise<number> =>
  endRoleGrantsById(
    supabase,
    grants.map((grant) => grant.id),
  );
