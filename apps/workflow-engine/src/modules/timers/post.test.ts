import { describe, expect, test } from "bun:test";
import type { ChatTimer } from "@repo/supabase/queries/commands/chat-timers";
import { ctx, httpError, noAnswer, servicesWith } from "@/modules/steps/twitch/test-kit";
import { fakeState } from "@/modules/steps/state/fake-state";
import { type PostDeps, postTimer, type TimerTurn } from "./post";

const NOW = Date.parse("2026-12-29T20:15:05Z");
const turn: TimerTurn = { timerId: "11111111-1111-4111-8111-111111111111", userId: ctx.userId, broadcasterId: ctx.broadcasterId, posts: 0, at: "2026-12-29T20:15:00.000Z" };
const TIMER: ChatTimer = {
  id: turn.timerId,
  name: "Discord",
  messages: ["Join us", "Come say hi"],
  every_minutes: 15,
  min_chat_messages: 5,
  highlight: false,
  enabled: true,
  enabled_at: "2026-12-01T10:00:00Z",
  last_posted_at: turn.at,
  posts: 1,
  messages_missing: null,
  problem: null,
};

type Reply = () => Promise<unknown>;
const sent: Reply = async () => ({ data: [{ message_id: "m1", is_sent: true, drop_reason: null }] });

function setup({ timer = {}, chat = sent, announcement = async () => undefined, ...change }: Partial<Omit<PostDeps, "services">> & { timer?: Partial<ChatTimer> | null; chat?: Reply; announcement?: Reply } = {}) {
  const said: unknown[] = [];
  const notes: unknown[] = [];
  const lost = new Map<string, number>();
  const twitch = {
    chat: {
      sendMessage: async (message: object) => (said.push(message), chat()),
      sendAnnouncement: async (message: string, color: string) => (said.push({ announcement: message, color }), announcement()),
    },
    channels: { getChannelInformation: async () => ({ game_name: "Minecraft", title: "Building a castle" }) },
  };
  const deps: PostDeps = {
    live: async () => ({ startedAt: new Date("2026-12-29T18:10:00Z") }),
    claim: async () => timer && { ...TIMER, ...timer, user_id: ctx.userId },
    note: async (_id, note) => void notes.push(note),
    grantedScopes: async () => ["user:write:chat", "moderator:manage:announcements"],
    services: {
      ...servicesWith(twitch),
      state: fakeState({ channel: { deaths: 12 } }).state,
      lostAnswers: { get: async (key) => lost.get(key) ?? null, save: async (key, at) => void lost.set(key, at), forget: async (key) => void lost.delete(key) },
    },
    now: () => NOW,
    ...change,
  };
  return { said, notes, post: (lastAttempt = true, change: Partial<TimerTurn> = {}) => postTimer(deps, { ...turn, ...change }, lastAttempt) };
}

describe("what a timer says", () => {
  test("its messages in turn, as the bot", async () => {
    const { post, said } = setup();
    for (const posts of [0, 1, 2]) expect(await post(true, { posts })).toEqual({ kind: "posted" });
    expect(said).toEqual(["Join us", "Come say hi", "Join us"].map((message) => ({ message, sender: "bot" })));
  });

  test("with the stream and the saved values in it", async () => {
    const { post, said } = setup({ timer: { messages: ["{{ event.uptime }} of {{ event.game }}, {{ event.title }}: {{ state.deaths }} deaths"] } });
    await post();
    expect(said).toEqual([{ message: "2 hours, 5 minutes of Minecraft, Building a castle: 12 deaths", sender: "bot" }]);
  });

  test("as an announcement when it is highlighted", async () => {
    const { post, said } = setup({ timer: { highlight: true } });
    expect(await post()).toEqual({ kind: "posted" });
    expect(said).toEqual([{ announcement: "Join us", color: "primary" }]);
  });
});

describe("when it says nothing", () => {
  test("no longer live, switched off or said already, and long after its minute", async () => {
    for (const change of [{ live: async () => null }, { timer: null }, { now: () => NOW + 11 * 60_000 }]) {
      const { post, said, notes } = setup(change);
      expect(await post()).toEqual({ kind: "not_now" });
      expect({ said, notes }).toEqual({ said: [], notes: [] });
    }
  });

  test("a permission that is missing, also after looking again", async () => {
    const asked: boolean[] = [];
    const { post, said, notes } = setup({ timer: { highlight: true }, grantedScopes: async (_user, fresh = false) => (asked.push(fresh), ["user:write:chat"]) });
    expect(await post()).toMatchObject({ kind: "refused" });
    expect({ said, asked }).toEqual({ said: [], asked: [false, true] });
    expect(notes).toEqual([{ problem: expect.stringContaining("Reconnect Twitch") }]);
  });
});

describe("when Twitch doesn't take it", () => {
  test("says why on the Timers tab, and forgets it once one gets through", async () => {
    const refused = setup({ chat: async () => ({ data: [{ message_id: "", is_sent: false, drop_reason: { message: "Slow mode is on" } }] }) });
    expect(await refused.post()).toMatchObject({ kind: "refused" });
    expect(refused.notes).toEqual([{ problem: "Twitch didn't show the message: Slow mode is on" }]);
    const again = setup({ timer: { problem: "Twitch didn't show the message" } });
    await again.post();
    expect(again.notes).toEqual([{ problem: null }]);
  });

  test("a login that ended asks for a new one, without another try", async () => {
    const { post, notes } = setup({ timer: { highlight: true }, announcement: async () => Promise.reject(httpError(401)) });
    expect(await post(false)).toEqual({ kind: "refused", problem: expect.stringContaining("Reconnect Twitch"), unexpected: undefined });
    expect(notes).toHaveLength(1);
  });

  test("a Twitch that is down is tried again, and named after the last try", async () => {
    const { post, notes } = setup({ chat: async () => Promise.reject(httpError(503)) });
    await expect(post(false)).rejects.toThrow("Chat message failed.");
    expect(notes).toEqual([]);
    expect(await post(true)).toMatchObject({ kind: "refused", problem: "Chat message failed.", unexpected: expect.anything() });
  });

  test("an announcement whose answer got lost isn't sent again", async () => {
    const { post, said } = setup({ timer: { highlight: true }, announcement: async () => Promise.reject(noAnswer()) });
    expect(await post(false)).toMatchObject({ kind: "refused", problem: expect.stringContaining("didn't answer") });
    await post(false);
    expect(said).toHaveLength(1);
  });
});
