import type { Guild } from "discord.js";
import { reportError } from "@repo/sentry";
import { forgetCommandIds } from "@/lib/voice/channel";
import { cleanTempChannels, refreshTempPermissions } from "@/lib/voice/lifecycle";
import { getHubs, invalidateVoiceHubs, loadNewTempChannels } from "@/lib/voice/store";
import { getServerAccess, mayStart, readServerAccess } from "@/modules/servers/access";
import { endRests, findLobbyProblems } from "./lobby";
import { forgetKnownProblems, showVoiceProblems, WHOLE_SERVER, type VoiceProblem } from "./problems";
import { isMissingRight } from "./refusal";

// What the rest of the bot asks of voice for one streamer's server. Making
// channels is in lobby.ts.

/** The switch, a lobby or the voice staff was saved. */
export function forgetVoice(guildId: string): void {
  invalidateVoiceHubs(guildId);
  forgetCommandIds(guildId);
  forgetKnownProblems(guildId);
  endRests(guildId);
}

const CANNOT_DELETE: VoiceProblem = {
  code: "cannot_delete",
  detail: "A temporary voice channel is empty, but the bot may not delete it. Give its role Manage Channels, or delete the channel yourself.",
};

/** Deletes what is empty, and says what is wrong when the bot isn't allowed to. Null when that isn't known. */
async function cleanUp(guild: Guild): Promise<VoiceProblem[] | null> {
  try {
    await cleanTempChannels(guild);
    return [];
  } catch (error) {
    if (isMissingRight(error)) return [CANNOT_DELETE];
    reportError(error, "discord-bot voice: clean up", { guildId: guild.id });
    return null;
  }
}

/**
 * Brings a server's temporary channels in line with what is saved and says on
 * the dashboard what keeps voice from working. Also with the switch off or the
 * plan ended: the channels that are open go on until they are empty.
 */
export async function updateVoice(guild: Guild): Promise<void> {
  // During an outage Discord's side is unknown, and an unknown channel looks like a deleted one.
  if (!guild.available) return;
  await loadNewTempChannels(guild.id);
  const leftOver = await cleanUp(guild);
  await refreshTempPermissions(guild);
  const problems = await findLobbyProblems(guild, await getServerAccess(guild.id));
  if (leftOver) problems.set(WHOLE_SERVER, leftOver);
  await showVoiceProblems(guild.id, problems, { everything: leftOver !== null });
}

/** A channel was deleted in Discord. When it was a lobby, or the category of one, the dashboard says so right away. */
export async function lobbyPartGone(guild: Guild, channelId: string): Promise<void> {
  const access = await readServerAccess(guild.id);
  if (!access || access.kind === "own" || !mayStart(access, "voice")) return;
  const hubs = await getHubs(guild.id);
  if (!hubs.some((hub) => hub.lobby_channel_id === channelId || hub.category_id === channelId)) return;
  await showVoiceProblems(guild.id, await findLobbyProblems(guild, access));
}
