import { expect, mock, test } from "bun:test";
import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";

mock.module("@/modules/workflows/live", () => ({ workflowIntake: null }));
const { createChatCounter } = await import("./chat-counter");

test("hands over how many messages each chat had since the last time, without our own", async () => {
  const handed: Record<string, number>[] = [];
  const counter = createChatCounter(async (messages) => void handed.push(Object.fromEntries(messages)));
  for (const chatter of ["1", "2", STREAMWIZARD_BOT_USER_ID, "1"]) counter.count("100", chatter);
  counter.count("200", "1");
  counter.count("300", STREAMWIZARD_BOT_USER_ID);
  await counter.flush();
  await counter.flush();
  counter.count("100", "1");
  await counter.flush();
  expect(handed).toEqual([{ "100": 3, "200": 1 }, { "100": 1 }]);
});
