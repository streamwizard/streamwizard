import type { VoiceState } from "discord.js";
import { voiceChanged } from "@repo/workflows/events/discord";
import type { TempChannel } from "@/lib/voice/rules";
import { ensureLoaded, getTempChannel, loadHubs } from "@/lib/voice/store";
import { readServerAccess } from "@/modules/servers/access";
import { handIn, inBackground } from "./hand-in";
import { serverMay } from "./limits";
import { knownTriggers, triggersIn } from "./live-triggers";
import { knownMember } from "./member-facts";
import { workflowServer } from "./server";

// "Someone joins a voice channel" and "Someone leaves a voice channel". A
// channel the bot made for somebody counts as its lobby, so going from the lobby
// into it, or from one of its channels to another, is neither.

/** The channel somebody was in or went to. Null out of voice. */
type Place = { channelId: string; temp: TempChannel | null } | null;
const placeOf = (channelId: string | null): Place => (channelId === null ? null : { channelId, temp: getTempChannel(channelId) });

/** The id of the channel it counts as. A channel whose lobby was deleted counts as itself. */
async function countsAs(guildId: string, place: Place): Promise<string | null> {
  if (!place?.temp?.hubId) return place?.channelId ?? null;
  const { hubId } = place.temp;
  return (await loadHubs(guildId)).find(({ id }) => id === hubId)?.lobby_channel_id ?? place.channelId;
}

/** For every change of somebody's voice state, muting included. */
export function hearVoice(before: VoiceState, after: VoiceState): void {
  const { guild } = after;
  const member = after.member ?? before.member;
  if (before.channelId === after.channelId || !member || member.user.bot) return;
  const at = new Date();
  inBackground("voice", guild.id, async () => {
    // First: the bot forgets its own channel soon after the last person left it.
    await ensureLoaded();
    const places = [placeOf(before.channelId), placeOf(after.channelId)] as const;

    const server = workflowServer(guild.id, await readServerAccess(guild.id));
    if (!server) return;
    const triggers = await knownTriggers();
    const wanted = {
      left: triggersIn(server, triggers, "discord.voice_left"),
      joined: triggersIn(server, triggers, "discord.voice_joined"),
    };
    if (wanted.left.length + wanted.joined.length === 0) return;

    const [left, joined] = [await countsAs(guild.id, places[0]), await countsAs(guild.id, places[1])];
    if (left === joined) return;
    for (const [change, voiceId] of [["left", left], ["joined", joined]] as const) {
      const voice = voiceId !== null && wanted[change].some(({ config }) => config.voiceId === voiceId) ? guild.channels.cache.get(voiceId) : undefined;
      if (!voice || !serverMay(guild.id, `discord.voice_${change}`)) continue;
      await handIn(
        server,
        voiceChanged({
          broadcasterId: server.broadcasterId,
          server: { id: guild.id, name: guild.name },
          member: knownMember(member),
          voice: { id: voice.id, name: voice.name },
          change,
          at,
        }),
      );
    }
  });
}
