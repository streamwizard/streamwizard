import { expect, test } from "bun:test";
import type { JoinedQueue, WaitingViewer } from "@repo/supabase/queries/commands/viewer-queue";
import { groupAnswer, queueAnswer, type QueueUse } from "./answers";

const joins = (name: string, outcome: JoinedQueue["outcome"], place: number | null = null): QueueUse => ({ name, did: "join", result: { outcome, place } });
const say = (...uses: QueueUse[]) => groupAnswer(uses, 14, "!join");

test("one person hears their place, a group how many wait", () => {
  expect(say(joins("Anna", "joined", 5))).toBe("@Anna is in, number 5");
  expect(say(joins("Anna", "joined", 12), joins("Ben", "joined", 13), joins("Chris", "joined", 14))).toBe("@Anna, @Ben and @Chris are in | 14 people wait");
  expect(groupAnswer([joins("A", "joined", 1), joins("B", "joined", 1)], 1, "!join")).toContain("1 person waits");
});

test("everything that happened is in one message", () => {
  const all = [joins("Anna", "joined", 14), joins("Ben", "already", 2), joins("Cleo", "needs_name"), { name: "Dan", did: "leave" } as const, joins("Eve", "full"), joins("Fay", "full")];
  expect(say(...all)).toBe("@Anna is in, number 14 | @Ben is number 2 | @Dan left the queue | @Cleo: type !join and your name in the game | The queue is full");
  expect(say(joins("Eve", "closed"), joins("Fay", "closed"))).toBe("The queue is closed");
  expect(say()).toBe("");
});

test("only the last thing somebody did counts", () => {
  expect(say(joins("Anna", "joined", 5), { name: "Anna", did: "leave" })).toBe("@Anna left the queue");
  expect(say(joins("Anna", "needs_name"), joins("Anna", "joined", 5))).toBe("@Anna is in, number 5");
});

test("sixty people at once fit in a chat message", () => {
  const many = Array.from({ length: 60 }, (_, n) => joins(`viewer_with_a_long_name_${n}`, "joined", n));
  const already = Array.from({ length: 60 }, (_, n) => joins(`somebody_else_with_a_name${n}`, "already", n));
  expect(say(...many)).toContain("more are in | 14 people wait");
  expect(say(...many, ...already, joins("x", "closed")).length).toBeLessThanOrEqual(500);
});

const waiting: WaitingViewer[] = ["Anna", "Ben", "Chris"].map((name, index) => ({ id: name, twitch_user_id: name, discord_user_id: null, name, game_name: null, games_played: 0, place: index + 1 }));
const asks = (change: Partial<Parameters<typeof queueAnswer>[0]>) => queueAnswer({ isOpen: true, perGame: 2, waiting, playing: [], askerId: "Zoe", join: "!join", ...change });

test("!queue says who is next, and what the asker wants to know", () => {
  expect(asks({})).toBe("Next: Anna and Ben | 3 people wait | Type !join to play along");
  expect(asks({ askerId: "Chris" })).toBe("You're number 3 | Next: Anna and Ben | 3 people wait");
  expect(asks({ waiting: [], playing: [{ name: "Dan", game_name: null, twitch_user_id: null }] })).toBe("Playing now: Dan | Nobody waits | Type !join to play along");
  expect(asks({ waiting: [], isOpen: false })).toBe("The queue is closed");
  expect(asks({ waiting: [] })).toBe("Nobody waits | Type !join to play along");
});
