import { expect, test } from "bun:test";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { getOverlayQueue } from "./viewer-queue";

const waiting = Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, twitch_user_id: `40${i}`, discord_user_id: null, name: `Waits ${i}`, game_name: "Tag#1234", games_played: 0, place: i + 1 }));
const join: TestRow = { user_id: "me", builtin: "join", enabled: true, on_twitch: true, names: ["play", "join"] };

/** The queue of "me", with these waiting. */
function client(queue: TestRow | null, { waits = waiting, command = join }: { waits?: TestRow[]; command?: TestRow } = {}) {
  const tables = createTestClient({
    viewer_queues: queue ? [{ user_id: "me", ...queue }] : [],
    viewer_queue_entries: [
      { id: "a", user_id: "me", playing_round: 2, name: "Plays now", twitch_user_id: "501", discord_user_id: "601", game_name: "Tag#1" },
      { id: "b", user_id: "me", playing_round: 1, name: "Played before", twitch_user_id: "502", discord_user_id: null, game_name: null },
      { id: "c", user_id: "somebody else", playing_round: 2, name: "Not mine", twitch_user_id: "503", discord_user_id: null, game_name: null },
    ],
    chat_commands: [{ ...join, user_id: "somebody else", names: ["other"] }, command],
  });
  return Object.assign(tables, { rpc: async () => ({ data: waits, error: null }) }) as typeof tables;
}

test("gives names and numbers only", async () => {
  expect(await getOverlayQueue(client({ is_open: true, round: 2 }), "me")).toEqual({
    open: true,
    playing: ["Plays now"],
    next: waiting.slice(0, 10).map(({ name }) => name),
    waiting: 12,
    join: "!play",
  });
});

test("nobody plays in a queue that was never used", async () => {
  expect(await getOverlayQueue(client(null, { waits: [] }), "me")).toEqual({ open: false, playing: [], next: [], waiting: 0, join: "!play" });
});

test("no command to join with when it is off, or off in Twitch chat", async () => {
  for (const off of [{ enabled: false }, { on_twitch: false }]) {
    expect((await getOverlayQueue(client({ is_open: true, round: 0 }, { command: { ...join, ...off } }), "me")).join).toBeNull();
  }
});
