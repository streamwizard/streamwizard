import type { Guild, GuildMember, VoiceBasedChannel } from "discord.js";
import type { VoiceHub } from "@repo/supabase/queries/discord/voice";
import { reportError } from "@repo/sentry";
import { TtlCache } from "@repo/ttl-cache";
import { findOwnedChannel, getHubs, loadHubs } from "@/lib/voice/store";
import { mayStart, readServerAccess, type ServerAccess } from "@/modules/servers/access";
import { checkHub, findLobby } from "./check-hub";
import { createForMember } from "./create";
import { makeChannel, makeChannelOrGiveUp } from "./make-channel";
import { showVoiceProblems, stopsLobby, type VoiceProblem } from "./problems";
import { readRefusal } from "./refusal";

// Somebody joins a lobby. This is the only place where a new channel starts, so
// the only one that asks whether voice is on in this server.

/**
 * Lobbies that make no channels for a while because Discord just refused one,
 * with the problem the streamer sees. Discord's limit on making channels counts
 * for the whole server, a missing right for one lobby.
 */
const resting = new TtlCache<{ problem: VoiceProblem | null }>({ ttlMs: 60_000 });
const serverKey = (guildId: string) => `${guildId}:`;
const lobbyKey = (guildId: string, hubId: string) => `${guildId}:${hubId}`;

/** The streamer saved something, maybe the fix: try again. Discord's limit doesn't go away by saving. */
export function endRests(guildId: string): void {
  resting.deleteWhere((key) => key.startsWith(serverKey(guildId)) && key !== serverKey(guildId));
}

const OVER_LIMIT: VoiceProblem = {
  code: "over_limit",
  detail: "Your plan allows fewer lobbies than you have, so this one makes no channels. The oldest ones work. Delete one to use this one.",
};

/** The lobbies the plan has room for. `hubs` is oldest first. */
const withinPlan = (access: ServerAccess, hubs: readonly VoiceHub[]): readonly VoiceHub[] =>
  access.kind === "active" ? hubs.slice(0, access.server.limits.max_voice_hubs) : hubs;

/** What is wrong with each lobby of a streamer's server right now, by its id. Throws when the lobbies can't be read. */
export async function findLobbyProblems(guild: Guild, access: ServerAccess): Promise<Map<string, VoiceProblem[]>> {
  if (access.kind === "own" || !mayStart(access, "voice")) return new Map();
  const hubs = await loadHubs(guild.id);
  const working = withinPlan(access, hubs);
  return new Map(
    hubs.map((hub) => {
      const slowed = resting.get(serverKey(guild.id))?.problem;
      const problems = working.includes(hub) ? checkHub(guild, hub) : [OVER_LIMIT];
      return [hub.id, slowed ? [...problems, slowed] : problems];
    }),
  );
}

/** A channel in a streamer's server. Whatever they can fix goes to their dashboard; anything else is thrown. */
async function createForStreamer(member: GuildMember, hub: VoiceHub, lobby: VoiceBasedChannel): Promise<void> {
  const guild = member.guild;
  // Somebody who has a channel is only moved back into it. That works in a full
  // category too, and while Discord lets the bot make no new ones.
  const hasChannel = findOwnedChannel(guild.id, member.id) !== null;
  if (resting.get(lobbyKey(guild.id, hub.id)) || (!hasChannel && resting.get(serverKey(guild.id)))) return;
  const problems = checkHub(guild, hub);
  let failure: { error: unknown } | null = null;

  if (hasChannel || !stopsLobby(problems)) {
    try {
      if (!(await createForMember(member, hub, lobby, makeChannelOrGiveUp))) return;
    } catch (error) {
      const { problem, restMs } = readRefusal(error);
      const key = problem?.code === "slowed_down" ? serverKey(guild.id) : lobbyKey(guild.id, hub.id);
      if (restMs > 0) resting.set(key, { problem }, { ttlMs: restMs });
      if (!problem) failure = { error };
      else if (!problems.some(({ code }) => code === problem.code)) problems.push(problem);
    }
  }

  await showVoiceProblems(guild.id, new Map([[hub.id, problems]]));
  if (failure) throw failure.error;
}

async function giveChannel(access: ServerAccess, hubs: readonly VoiceHub[], member: GuildMember, lobby: VoiceBasedChannel): Promise<void> {
  if (member.user.bot) return;
  const hub = withinPlan(access, hubs).find((h) => h.lobby_channel_id === lobby.id);
  if (!hub) return;
  try {
    if (access.kind === "own") await createForMember(member, hub, lobby, makeChannel);
    else await createForStreamer(member, hub, lobby);
  } catch (error) {
    reportError(error, "discord-bot voice: create channel", { guildId: member.guild.id, hubId: hub.id });
  }
}

/** Somebody came into a voice channel. When it is a lobby, they get a channel of their own. */
export async function joinLobby(member: GuildMember, channel: VoiceBasedChannel): Promise<void> {
  const access = await readServerAccess(member.guild.id);
  if (!access || !mayStart(access, "voice")) return;
  await giveChannel(access, await getHubs(member.guild.id), member, channel);
}

/** Gives a channel to everybody who is already waiting in a lobby: no voice event will come for them. */
export async function seatWaitingMembers(guild: Guild): Promise<void> {
  const access = await readServerAccess(guild.id);
  if (!guild.available || !access || !mayStart(access, "voice")) return;
  const hubs = await getHubs(guild.id);
  for (const hub of hubs) {
    const lobby = findLobby(guild, hub);
    if (!lobby) continue;
    for (const member of [...lobby.members.values()]) await giveChannel(access, hubs, member, lobby);
  }
}
