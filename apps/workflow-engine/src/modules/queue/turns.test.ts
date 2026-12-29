import { describe, expect, test } from "bun:test";
import type { EventJob } from "@repo/workflows/queues";
import { ctx, httpError, servicesWith } from "@/modules/steps/twitch/test-kit";
import { queueTurns, type TellDeps, tellTurn, type TurnJob } from "./turns";

const job: TurnJob = { userId: ctx.userId, round: 3, chainDepth: 1 };
const PLAYERS = [
  { id: "1", twitch_user_id: "1", discord_user_id: null, name: "Anna", game_name: "AnnaPlays" },
  { id: "2", twitch_user_id: "2", discord_user_id: null, name: "Ben", game_name: null },
];
const sent = async (): Promise<unknown> => ({ data: [{ message_id: "m1", is_sent: true, drop_reason: null }] });

function setup({ text = "It's your turn: {{ event.names }}. {{ event.gameNames }}, {{ event.waiting }} wait", chat = sent, ...change }: Partial<TellDeps> & { text?: string; chat?: () => Promise<unknown> } = {}) {
  const said: unknown[] = [];
  const events: [EventJob, string][] = [];
  const told: unknown[] = [];
  const lost = new Map<string, number>();
  const deps: TellDeps = {
    queue: async () => ({ round: 3, turn_text: text }),
    players: async () => PLAYERS,
    waiting: async () => 10,
    channelId: async () => ctx.broadcasterId,
    queueEvent: async (event, id) => void events.push([event, id]),
    told: async (turn) => void told.push(turn),
    services: {
      ...servicesWith({ chat: { sendMessage: async (message: object) => (said.push(message), chat()) } }),
      lostAnswers: { get: async (key) => lost.get(key) ?? null, save: async (key, at) => void lost.set(key, at), forget: async (key) => void lost.delete(key) },
    },
    ...change,
  };
  return { said, events, told, tell: (lastAttempt = true) => tellTurn(deps, job, lastAttempt) };
}

describe("telling chat whose turn it is", () => {
  test("with the streamer's text, and starts the workflows that wait for it", async () => {
    const { tell, said, events, told } = setup();
    expect(await tell()).toEqual({ kind: "posted" });
    expect(said).toEqual([{ message: "It's your turn: @Anna and @Ben. AnnaPlays and Ben, 10 wait", sender: "bot" }]);
    expect(events).toMatchObject([[{ userId: ctx.userId, chainDepth: 1, event: { type: "queue.turn", broadcasterId: ctx.broadcasterId, data: { names: "Anna and Ben", count: 2, waiting: 10 } } }, expect.stringContaining("queue-")]]);
    expect(told).toEqual([{ userId: ctx.userId, round: 3 }]);
  });

  test("without an @ for who joined in Discord and isn't on Twitch", async () => {
    const { tell, said } = setup({ text: "{{ event.names }}", players: async () => [PLAYERS[0]!, { id: "3", twitch_user_id: null, discord_user_id: "7", name: "Cleo", game_name: null }] });
    await tell();
    expect(said).toMatchObject([{ message: "@Anna and Cleo" }]);
  });

  test("without a text only the workflows hear it", async () => {
    const { tell, said, events, told } = setup({ text: "" });
    await tell();
    expect([said.length, events.length, told.length]).toEqual([0, 1, 1]);
  });

  test("not when the next ones were taken already, or all of them left", async () => {
    for (const change of [{ queue: async () => ({ round: 4, turn_text: "x" }) }, { players: async () => [] }, { channelId: async () => null }]) {
      const { tell, said, events } = setup(change);
      expect(await tell()).toEqual({ kind: "not_now" });
      expect([said, events]).toEqual([[], []]);
    }
  });

  test("a hiccup at Twitch is tried again, and given up in the end", async () => {
    const { tell, told } = setup({ chat: async () => Promise.reject(httpError(500)) });
    expect(tell(false)).rejects.toThrow();
    expect(told).toEqual([]);
    expect(await tell(true)).toMatchObject({ kind: "refused", unexpected: expect.any(Error) });
    expect(told).toHaveLength(1);
  });

  test("a bot that may not chat there is a no", async () => {
    const { tell, told } = setup({ chat: async () => Promise.reject(httpError(403)) });
    expect(await tell(false)).toEqual({ kind: "refused", unexpected: undefined });
    expect(told).toHaveLength(1);
  });

  test("a name somebody typed is only ever text", async () => {
    const { tell, said } = setup({ text: "{{ event.gameNames }}", players: async () => [{ id: "1", twitch_user_id: "1", discord_user_id: null, name: "Anna", game_name: "{{ event.nope }}" }] });
    expect(await tell()).toEqual({ kind: "posted" });
    expect(said).toMatchObject([{ message: "{{ event.nope }}" }]);
  });
});

test("a round is one job, whoever hands it in", async () => {
  const added: unknown[] = [];
  const asked: unknown[] = [];
  const queue = { toTell: async (_since: Date, userId?: string) => (asked.push(userId), [{ userId: ctx.userId, round: 3 }]), add: async (one: TurnJob, id: string) => void added.push([one.chainDepth, id]) };
  await queueTurns(queue, ctx.userId, 2);
  await queueTurns(queue);
  expect(asked).toEqual([ctx.userId, undefined]);
  expect(added).toEqual([[2, `queue_${ctx.userId}_3`], [0, `queue_${ctx.userId}_3`]]);
});
