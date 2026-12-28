import type { TwitchApi } from "@repo/twitch-api";
import { type Command, type CommandInput, CommandSchema } from "./schema";
import type { CommandPerson } from "./who";

// Only for tests.

export const STREAMER = "1000";
let made = 0;

export const command = (settings: Partial<CommandInput> = {}): Command => ({
  ...CommandSchema.parse({ names: [`command${++made}`], answer: "Hi", ...settings }),
  id: `id-${made}`,
});

export const chatter = (id: string, badges: string[] = []): CommandPerson => ({
  platform: "twitch",
  name: `Name${id}`,
  message: {
    id: "event",
    type: "stream.chat_message",
    broadcasterId: STREAMER,
    occurredAt: "2027-01-01T00:00:00Z",
    data: {
      user: { id, login: `name${id}`, name: `Name${id}` },
      messageId: "message",
      text: "",
      command: "",
      args: "",
      badges: badges.map((setId) => ({ setId, id: "1", info: "" })),
      isReply: false,
      sourceBroadcasterId: null,
    },
  } as Extract<CommandPerson, { platform: "twitch" }>["message"],
});

type Member = Extract<CommandPerson, { platform: "discord" }>;
/** Somebody in Discord, with the Twitch account they connected. */
export const member = (twitchId: string | null = null, patch: Partial<Member> = {}): Member => ({
  platform: "discord",
  name: "Member",
  roleIds: [],
  isOwner: false,
  twitchAccount: async () => (twitchId ? { id: twitchId, name: `Name${twitchId}` } : null),
  ...patch,
});

/** What Twitch says in a test. `away` makes every question fail. */
export const twitchSays = {
  away: false,
  calls: [] as string[],
  followedAt: {} as Record<string, string>,
  moderators: [] as string[],
  vips: [] as string[],
  editors: [] as string[],
  /** Roles the streamer didn't let us look up yet. */
  hidden: [] as string[],
  subscribers: [] as string[],
  startedAt: null as string | null,
  title: "Evening stream",
  game: "Minecraft",
};

const say = <T>(what: string, answer: () => T): Promise<T> => {
  twitchSays.calls.push(what);
  return twitchSays.away || twitchSays.hidden.includes(what) ? Promise.reject(new Error("503")) : Promise.resolve(answer());
};
const among = (ids: string[], list: string[]) => ids.filter((id) => list.includes(id)).map((user_id) => ({ user_id }));

export const fakeTwitch = {
  followers: { getFollowInfo: (id: string) => say("follow", () => (twitchSays.followedAt[id] ? { followed_at: twitchSays.followedAt[id] } : null)) },
  subscriptions: { getViewerSubscriptionTier: (id: string) => say("sub", () => (twitchSays.subscribers.includes(id) ? "1000" : null)) },
  moderation: {
    getVipsAmong: (ids: string[]) => say("vip", () => among(ids, twitchSays.vips)),
    getModeratorsAmong: (ids: string[]) => say("moderator", () => among(ids, twitchSays.moderators)),
  },
  streams: { getStreamWithAppToken: () => say("stream", () => (twitchSays.startedAt ? { started_at: twitchSays.startedAt } : undefined)) },
  channels: {
    getEditorIds: () => say("editors", () => twitchSays.editors),
    getChannelInformation: () => say("channel", () => ({ broadcaster_name: "Streamer", title: twitchSays.title, game_name: twitchSays.game })),
    updateChannelInfo: (_id: string, { title }: { title?: string }) => say("update", () => void (twitchSays.title = title ?? twitchSays.title)),
  },
  search: {
    lookupUser: () => say("user", () => ({ created_at: "2024-01-01T00:00:00Z" })),
    lookupUserByLogin: (login: string) => say("user", () => (login === "friend" ? { id: "5", login, display_name: "Friend" } : undefined)),
    searchCategories: (text: string) => say("search", () => (text === "nothing" ? [] : [{ id: "9", name: "Just Chatting" }])),
  },
  clips: { createClip: () => say("clip", () => ({ data: [{ id: "Funny" }] })) },
} as unknown as TwitchApi;
