import { expect, mock, test } from "bun:test";
import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";

mock.module("@/modules/workflows/live", () => ({ workflowIntake: null }));
const { createChatCounter } = await import("./chat-counter");

let messages = 0;
const newId = () => `m${++messages}`;

test("hands over how many messages each chat had since the last time, without our own", async () => {
  const handed: Record<string, number>[] = [];
  const counter = createChatCounter(async (messages) => void handed.push(Object.fromEntries(messages)));
  for (const chatter of ["1", "2", STREAMWIZARD_BOT_USER_ID, "1"]) counter.count("100", chatter, newId());
  counter.count("200", "1", newId());
  counter.count("300", STREAMWIZARD_BOT_USER_ID, newId());
  await counter.flush();
  await counter.flush();
  counter.count("100", "1", newId());
  await counter.flush();
  expect(handed).toEqual([{ "100": 3, "200": 1 }, { "100": 1 }]);
});

test("counts a message that comes in twice once, also after it was handed over", async () => {
  const handed: Record<string, number>[] = [];
  const counter = createChatCounter(async (counted) => void handed.push(Object.fromEntries(counted)));
  for (const id of ["a", "b", "a"]) counter.count("100", "1", id);
  await counter.flush();
  counter.count("100", "1", "b");
  await counter.flush();
  counter.count("100", "1", "c");
  // Another channel's chat is its own, whatever the id.
  counter.count("200", "1", "a");
  await counter.flush();
  expect(handed).toEqual([{ "100": 2 }, { "100": 1, "200": 1 }]);
});
