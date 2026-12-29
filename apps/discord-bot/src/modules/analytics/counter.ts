import type { ChannelActivity, MemberActivity, ServerActivity } from "@repo/supabase/queries/discord/servers/analytics";

// What happened since the last time it was saved, in memory. Who did it is only
// in here where the streamer counts per member, and then never with the channel.

type What = "messages" | "reactions" | "voice_seconds";
/** Something about a message next to where it was. */
export type MessageTrait = "replies" | "files" | "thread_messages";
type MemberEvent = "joins" | "leaves" | "left_early";

type Numbers = Record<MessageTrait | MemberEvent | "voice_peak", number>;

interface Counts {
  numbers: Numbers;
  channels: Map<string, Omit<ChannelActivity, "id">>;
  emoji: Map<string, number>;
  people: Map<string, Omit<MemberActivity, "id">>;
}

export interface ActivityCounter {
  add(guildId: string, channelId: string, what: What, amount?: number): void;
  addPerson(guildId: string, userId: string, what: What, amount?: number): void;
  addNumber(guildId: string, what: MessageTrait | MemberEvent): void;
  addEmoji(guildId: string, emoji: string): void;
  /** How many people are talking now. The most of them is what counts. */
  sawTalking(guildId: string, people: number): void;
  /** What a server has, which then starts at nothing again. */
  take(guildId: string): Omit<ServerActivity, "seconds" | "members" | "boosts">;
  forget(guildId: string): void;
  forgetPerson(guildId: string, userId: string): void;
  /** The servers where something happened that wasn't taken yet. */
  busyServers(): string[];
}

/** Adds to what somebody or some channel has. */
function addTo(counts: Map<string, Record<What, number>>, id: string, what: What, amount: number): void {
  const known = counts.get(id) ?? { messages: 0, reactions: 0, voice_seconds: 0 };
  known[what] += amount;
  counts.set(id, known);
}

export function createActivityCounter(): ActivityCounter {
  const servers = new Map<string, Counts>();

  const countsOf = (guildId: string): Counts => {
    const known = servers.get(guildId);
    if (known) return known;
    const fresh: Counts = {
      numbers: { joins: 0, leaves: 0, left_early: 0, replies: 0, files: 0, thread_messages: 0, voice_peak: 0 },
      channels: new Map(),
      emoji: new Map(),
      people: new Map(),
    };
    servers.set(guildId, fresh);
    return fresh;
  };

  return {
    add: (guildId, channelId, what, amount = 1) => addTo(countsOf(guildId).channels, channelId, what, amount),
    addPerson: (guildId, userId, what, amount = 1) => addTo(countsOf(guildId).people, userId, what, amount),
    addNumber(guildId, what) {
      countsOf(guildId).numbers[what]++;
    },
    addEmoji(guildId, emoji) {
      const counts = countsOf(guildId).emoji;
      counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
    },
    sawTalking(guildId, people) {
      const { numbers } = countsOf(guildId);
      numbers.voice_peak = Math.max(numbers.voice_peak, people);
    },
    take(guildId) {
      const { numbers, channels, emoji, people } = countsOf(guildId);
      servers.delete(guildId);
      return {
        guild_id: guildId,
        ...numbers,
        channels: [...channels].map(([id, counts]) => ({ id, ...counts })),
        emoji: [...emoji].map(([name, times]) => ({ emoji: name, times })),
        people: [...people].map(([id, counts]) => ({ id, ...counts })),
      };
    },
    forget(guildId) {
      servers.delete(guildId);
    },
    forgetPerson(guildId, userId) {
      servers.get(guildId)?.people.delete(userId);
    },
    busyServers: () => [...servers.keys()],
  };
}

/** The one the listeners and the job share. */
export const activity = createActivityCounter();
