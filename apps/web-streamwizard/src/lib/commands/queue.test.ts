import { expect, test } from "bun:test";
import { QUEUE_DEFAULTS } from "@repo/schemas/viewer-queue";
import type { WaitingViewer } from "@repo/supabase/queries/commands/viewer-queue";
import { cardLabel, cardPlace, changeWaiting, fromQueueDraft, queueDraft, turnExample, waitsText } from "./queue";

const waiting: WaitingViewer[] = ["Anna", "Ben", "Chris"].map((name, index) => ({ id: name, twitch_user_id: null, discord_user_id: null, name, game_name: null, games_played: 0, place: index + 1 }));
const shown = (list: WaitingViewer[]) => list.map(({ name, place }) => `${place} ${name}`);

test("moving up and taking out shows right away, with the places that go with it", () => {
  expect(shown(changeWaiting(waiting, { id: "Chris", to: "top" }))).toEqual(["1 Chris", "2 Anna", "3 Ben"]);
  expect(shown(changeWaiting(waiting, { id: "Ben", to: "out" }))).toEqual(["1 Anna", "2 Chris"]);
  expect(shown(changeWaiting(waiting, { id: "gone", to: "top" }))).toEqual(["1 Anna", "2 Ben", "3 Chris"]);
});

test("the settings come back as they were typed, and nothing else of the queue does", () => {
  const draft = queueDraft({ ...QUEUE_DEFAULTS, is_open: true, round: 3 } as typeof QUEUE_DEFAULTS);
  expect(fromQueueDraft(draft)).toEqual({ settings: QUEUE_DEFAULTS, errors: null });
  expect(fromQueueDraft({ ...draft, players_per_game: "", max_waiting: "9999" }).errors).toEqual({ players_per_game: "Pick a number from 1 to 50.", max_waiting: "Pick a number from 1 to 500." });
});

test("in words", () => {
  expect([0, 1, 14].map(waitsText)).toEqual(["Nobody waits", "1 person waits", "14 people wait"]);
  expect(turnExample(QUEUE_DEFAULTS.turn_text)).toBe("It's your turn: @Anna, @Ben, @Chris and @Dan. Get ready!");
});

test("a channel that isn't in Discord's list any more is said to be lost", () => {
  const server = { channels: [{ id: "1", name: "#general", category: "Text", isAnnouncement: false }], problem: null };
  expect(cardPlace(server, "1")).toEqual({ options: [{ value: "1", label: "#general", group: "Text" }], isLost: false });
  expect([cardPlace(server, "2").isLost, cardPlace(server, "").isLost]).toEqual([true, false]);
});

test("only the channel the message is in is said to have it", () => {
  expect([cardLabel(null, ""), cardLabel(null, "1")]).toEqual(["Pick a channel", "Pick a channel"]);
  expect(cardLabel("1", "1")).toBe("It's in this channel");
  // Picked but not moved yet, also after a move that was refused.
  expect(cardLabel("1", "2")).toBe("It's not in this channel yet");
  // Just taken away.
  expect(cardLabel("1", "")).toBe("Pick a channel");
});
