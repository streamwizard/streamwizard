import "server-only";

import { DiscordApi, type DiscordChannel, type DiscordRole, readServerRoles } from "@repo/discord-api";
import { type RoleRefusal, whyRoleNotAllowed } from "@repo/discord-api/role-rules";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listReservedRoleIds } from "@repo/supabase/queries/discord/servers/reserved-roles";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { TtlCache } from "@repo/ttl-cache";
import { SERVER_STOPS } from "@/lib/discord/stops";
import { checkDiscordServer } from "@/server/discord/servers/access";

/** How old Discord's answer may be for a list, or to say yes. */
const LIST_MS = 60_000;
/** And to say no: the streamer may have put it right in Discord a moment ago. */
const REFUSAL_MS = 5_000;
/**
 * And right after something changed there. The bot waits longer than this after
 * a change before it tells the dashboard (TOO_YOUNG_MS in its dashboard-signal.ts),
 * so an answer that is this young has the change in it.
 */
const LIVE_MS = 1_000;

export interface ServerLists {
  readAt: number;
  /** Without the ones the bot can't see, which Discord leaves out, and the private ones that the account that added the bot can't see itself. */
  channels: DiscordChannel[];
  roles: DiscordRole[];
  /**
   * Why the bot may not give a role, or null when it may. `forModerators` is only
   * for the rule that gives a role to the channel's Twitch moderators: that role
   * may moderate.
   */
  whyNotGive(roleId: string, options?: { forModerators?: boolean }): RoleRefusal | "actor_missing" | null;
}

const cache = new TtlCache<ServerLists>({ ttlMs: LIST_MS, maxEntries: 500 });

type ServerToRead = Pick<DiscordServer, "guild_id" | "added_by_discord_user_id">;

async function read({ guild_id: guildId, added_by_discord_user_id: actorUserId }: ServerToRead): Promise<ServerLists> {
  const readAt = Date.now();
  const [channels, { roles, bot, actor, isHiddenFromActor }, reservedRoleIds] = await Promise.all([
    new DiscordApi({ guildId }).guilds.listChannels(),
    readServerRoles({ guildId, actorUserId }),
    listReservedRoleIds(supabaseAdmin, guildId),
  ]);
  return {
    readAt,
    channels: channels.filter((channel) => !isHiddenFromActor(channel)),
    roles,
    whyNotGive(roleId, { forModerators = false } = {}) {
      const role = roles.find((candidate) => candidate.id === roleId) ?? null;
      const refusal = whyRoleNotAllowed({ role, guildId, bot, reservedRoleIds, forModerators, actor: actor ?? undefined });
      return refusal ?? (actor ? null : "actor_missing");
    },
  };
}

async function readServerLists(server: ServerToRead, maxAgeMs: number): Promise<ServerLists> {
  const key = `${server.guild_id}:${server.added_by_discord_user_id}`;
  const known = cache.get(key);
  if (known && Date.now() - known.readAt <= maxAgeMs) return known;
  const lists = await read(server);
  cache.set(key, lists);
  return lists;
}

export type ServerLook =
  | { status: "ready"; lists: ServerLists }
  /** Discord or the database didn't answer, which says nothing about what is in the server. */
  | { status: "not_answering" }
  /** Nothing of this server may be used now. `text` says why, for the streamer. */
  | { status: "stopped"; text: string };

/**
 * The channels and roles of a server of this account, after checking that it is
 * theirs and that they still manage it. `again`: asks Discord once more when the
 * last answer is over a few seconds old: for a page somebody opens, and before
 * telling them that something isn't there. `live`: asks again now, because
 * something changed. Never throws.
 */
export async function lookAtServer(userId: string, guildId: string, { again = false, live = false } = {}): Promise<ServerLook> {
  try {
    const access = await checkDiscordServer(userId, guildId);
    if (access.status === "not_found") return { status: "stopped", text: "This server isn't on your account any more." };
    if (access.status === "stopped") {
      return access.why === "not_answering" ? { status: "not_answering" } : { status: "stopped", text: SERVER_STOPS[access.why].text };
    }
    return { status: "ready", lists: await readServerLists(access.server, live ? LIVE_MS : again ? REFUSAL_MS : LIST_MS) };
  } catch (error) {
    reportError(error, "workflows.discord-lists", { guildId });
    return { status: "not_answering" };
  }
}

/** For tests. */
export const forgetServerLists = (): void => cache.clear();
