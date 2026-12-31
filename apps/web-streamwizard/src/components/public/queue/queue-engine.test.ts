import { expect, test } from "bun:test";
import { join, next, nextViewer, setOpen, startQueue, VIEWERS } from "./queue-engine";

const said = (queue: { lines: readonly { text: string }[] }) => queue.lines.at(-1)!.text;

test("starts with a game going on and people waiting", () => {
  const queue = startQueue();
  expect(queue.playing).toHaveLength(4);
  expect(queue.waiting).toEqual(["SnackSam", "NoScopeNina"]);
});

test("somebody new goes in front of somebody who already played", () => {
  const again = join(startQueue(), "LootLars");
  expect(said(again)).toBe("@LootLars is in, number 3");
  const withYou = join(again, "you");
  expect(said(withYou)).toBe("@you is in, number 3");
  expect(withYou.waiting.at(-1)).toBe("LootLars");
});

test("typing it twice keeps your place", () => {
  const once = join(startQueue(), "you");
  const twice = join(once, "you");
  expect(twice.waiting).toEqual(once.waiting);
  expect(said(twice)).toBe("@you is number 3");
});

test("a closed queue lets nobody in, but still empties", () => {
  const closed = join(setOpen(startQueue(), false), "you");
  expect(said(closed)).toBe("The queue is closed");
  const taken = next(closed);
  expect(said(taken)).toBe("It's your turn: @SnackSam and @NoScopeNina. Get ready!");
  expect(taken.waiting).toEqual([]);
  expect(next(taken).playing).toEqual([]);
});

test("there is a next viewer until everybody is in", () => {
  let queue = startQueue();
  for (let viewer = nextViewer(queue); viewer; viewer = nextViewer(queue)) queue = join(queue, viewer);
  expect(queue.playing.length + queue.waiting.length).toBe(VIEWERS.length);
});
