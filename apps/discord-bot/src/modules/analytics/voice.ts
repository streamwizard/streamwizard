import type { Guild } from "discord.js";
import type { StreamerServerAccess } from "@/modules/servers/access";
import type { ActivityCounter } from "./counter";
import { countedUnder, countsPeople } from "./where";

/** A channel with one person in it isn't a conversation. */
const ENOUGH_PEOPLE = 2;

/** Who talks with each other per voice channel, or could: not the ones who are muted, deafened or in the channel for people who are away. */
export function peopleTalking(guild: Guild): Map<string, string[]> {
  const people = new Map<string, string[]>();
  for (const { channelId, member, mute, deaf } of guild.voiceStates.cache.values()) {
    if (!channelId || channelId === guild.afkChannelId || !member || member.user.bot || mute || deaf) continue;
    people.set(channelId, [...(people.get(channelId) ?? []), member.id]);
  }
  return new Map([...people].filter(([, ids]) => ids.length >= ENOUGH_PEOPLE));
}

/** Adds the time since the last look for everybody who is in a conversation now. */
export async function countVoice(guild: Guild, access: StreamerServerAccess, seconds: number, counter: ActivityCounter): Promise<void> {
  let talking = 0;
  for (const [channelId, people] of peopleTalking(guild)) {
    const channel = guild.channels.cache.get(channelId);
    const under = channel && (await countedUnder(channel, access));
    if (!under) continue;
    talking += people.length;
    counter.add(guild.id, under, "voice_seconds", people.length * seconds);
    if (countsPeople(access)) for (const userId of people) counter.addPerson(guild.id, userId, "voice_seconds", seconds);
  }
  if (talking > 0) counter.sawTalking(guild.id, talking);
}
