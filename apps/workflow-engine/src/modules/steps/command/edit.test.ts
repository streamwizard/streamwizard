import { expect, test } from "bun:test";
import { ctx, servicesWith } from "../twitch/test-kit";
import { commandAddHandler, commandEditHandler, commandRemoveHandler } from "./edit";

test("passes on the name and all of the text, and gives what happened", async () => {
  const asked: string[][] = [];
  const answer = (done: boolean, result: string) => async (...args: string[]) => (asked.push(args), { done, result });
  const services = { ...servicesWith({}), editCommands: { add: answer(true, "Added !rules."), edit: answer(false, "There's no !rules."), remove: answer(true, "Removed !rules.") } };
  const text = "be nice ".repeat(50).trim();
  const config = { name: "{{ event.secondWord }}", answer: "{{ event.afterSecondWord }}" };
  const input = { config, scope: { event: { secondWord: "!rules", afterSecondWord: text } }, ctx, services };

  expect(await commandAddHandler.run(input)).toEqual({ ok: true, message: "Added !rules.", outputs: { done: true, result: "Added !rules." } });
  // Nothing went wrong in the workflow: chat hears why.
  expect(await commandEditHandler.run(input)).toMatchObject({ ok: true, outputs: { done: false, result: "There's no !rules." } });
  expect(await commandRemoveHandler.run(input)).toMatchObject({ ok: true, outputs: { done: true } });
  expect(asked).toEqual([[ctx.userId, "!rules", text], [ctx.userId, "!rules", text], [ctx.userId, "!rules"]]);
});
