import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listProblems, type DiscordServerProblem } from "@repo/supabase/queries/discord/servers/problems";
import {
  listAllServers,
  listBlockedServers,
  type DiscordServerBlock,
  type ListedDiscordServer,
} from "@repo/supabase/queries/discord/servers/servers";
import { listDiscordBotAccounts, type DiscordBotAccount } from "@repo/supabase/queries/subscriptions/discord-bot-accounts";
import { listBannedUserIds } from "@repo/supabase/queries/users/banned-accounts";
import { getUserIdentities, type UserIdentity } from "@repo/supabase/queries/users/identity";
import { userAvatarUrl, userDisplayName } from "@/lib/users/users";
import type { StreamerServer } from "@/types/discord";

// Server-only. Every streamer's Discord server for the staff page, with why it
// is in the state it's in. StreamWizard's own server isn't one of them.

export interface StreamerServersData {
  accounts: DiscordBotAccount[];
  servers: StreamerServer[];
}

export async function loadStreamerServers(): Promise<StreamerServersData> {
  const [accounts, listed, blocks] = await Promise.all([
    listDiscordBotAccounts(supabaseAdmin),
    listAllServers(supabaseAdmin),
    listBlockedServers(supabaseAdmin),
  ]);
  const ownersOfEnded = listed.filter(({ state }) => state === "ended").map(({ server }) => server.user_id);
  const [people, banned, problems] = await Promise.all([
    getUserIdentities(supabaseAdmin, [
      ...listed.map(({ server }) => server.user_id),
      ...blocks.flatMap((block) => block.blocked_by ?? []),
    ]),
    listBannedUserIds(supabaseAdmin, [...new Set(ownersOfEnded)]),
    // A server the bot is out of has nothing left to fix.
    Promise.all(listed.filter(({ state }) => state !== "removed").map(({ server }) => listProblems(supabaseAdmin, server.guild_id))),
  ]);
  const invited = new Set(accounts.filter(({ plan }) => plan.counts).map(({ userId }) => userId));
  return { accounts, servers: toStreamerServers({ listed, blocks, people, banned, invited, problems: problems.flat() }) };
}

interface ServerFacts {
  listed: ListedDiscordServer[];
  blocks: DiscordServerBlock[];
  people: Map<string, UserIdentity>;
  /** Owners who are banned now, of the servers that ended. */
  banned: Set<string>;
  /** Accounts with a plan for the bot that counts now. */
  invited: Set<string>;
  problems: DiscordServerProblem[];
}

/** The newest server on top, then the blocks that are all that is left of a server. */
export function toStreamerServers({ listed, blocks, people, banned, invited, problems }: ServerFacts): StreamerServer[] {
  const person = (userId: string | null) => {
    const found = userId ? people.get(userId) : undefined;
    return found ? { userId: found.userId, name: userDisplayName(found), avatarUrl: userAvatarUrl(found) } : null;
  };
  const toBlock = (block: DiscordServerBlock) => ({ reason: block.reason, at: block.created_at, by: person(block.blocked_by)?.name ?? null });
  const blockOf = new Map(blocks.map((block) => [block.guild_id, block]));

  const endReason = ({ server }: ListedDiscordServer): StreamerServer["endReason"] => {
    if (server.access_lost_at) return "access_lost";
    if (banned.has(server.user_id)) return "owner_banned";
    return invited.has(server.user_id) ? null : "no_invite";
  };

  const known = listed.map((entry): StreamerServer => {
    const { state, server } = entry;
    const block = blockOf.get(server.guild_id);
    return {
      guildId: server.guild_id,
      name: server.name,
      iconUrl: server.icon_hash ? `https://cdn.discordapp.com/icons/${server.guild_id}/${server.icon_hash}.png?size=64` : null,
      owner: person(server.user_id),
      state: block ? "off" : state,
      endReason: !block && state === "ended" ? endReason(entry) : null,
      botIsIn: state !== "removed",
      addedAt: server.added_at,
      endedAt: server.ended_at,
      removedAt: server.removed_at,
      block: block ? toBlock(block) : null,
      problems: problems
        .filter((problem) => problem.guild_id === server.guild_id)
        .map(({ feature, code, subject_id: subjectId, detail, first_seen_at: since }) => ({ feature, code, subjectId, detail, since })),
    };
  });
  known.reverse();

  const listedIds = new Set(listed.map(({ server }) => server.guild_id));
  const onlyBlocked = blocks
    .filter((block) => !listedIds.has(block.guild_id))
    .map(
      (block): StreamerServer => ({
        guildId: block.guild_id,
        name: null,
        iconUrl: null,
        owner: null,
        state: "off",
        endReason: null,
        botIsIn: false,
        addedAt: null,
        endedAt: null,
        removedAt: null,
        block: toBlock(block),
        problems: [],
      }),
    );
  return [...known, ...onlyBlocked];
}
