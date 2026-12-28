import { expect, test } from "bun:test";
import { ctx, servicesWith } from "../twitch/test-kit";
import { commandEditHandler } from "./edit";

test("passes on all of what somebody typed, and gives what happened", async () => {
  const typed: string[][] = [];
  const services = {
    ...servicesWith({}),
    editCommands: async (...asked: [string, string]) => {
      typed.push(asked);
      return { done: true, result: "Added !rules." };
    },
  };
  const text = `add !rules ${"be nice ".repeat(50).trim()}`;
  const result = await commandEditHandler.run({ config: { text: "{{ event.text }}" }, scope: { event: { text } }, ctx, services });
  expect(typed).toEqual([[ctx.userId, text]]);
  expect(result).toEqual({ ok: true, message: "Added !rules.", outputs: { done: true, result: "Added !rules." } });
});
