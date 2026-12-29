import { expect, test } from "bun:test";
import type { EditResult } from "@repo/commands/edit";
import { branchesOf } from "@repo/workflows/definition/graph";
import { ctx, servicesWith } from "../twitch/test-kit";
import { commandAddHandler, commandEditHandler, commandRemoveHandler } from "./edit";

const text = "be nice ".repeat(50).trim();
const config = { name: "{{ event.secondWord }}", answer: "{{ event.afterSecondWord }}" };
const scope = { event: { secondWord: "!Rules", afterSecondWord: text } };

test("passes on the name and all of the text, and goes the way of what happened", async () => {
  const asked: string[][] = [];
  const answer = (outcome: EditResult["outcome"]) => async (...args: string[]) => (asked.push(args), { outcome, name: "!rules", message: "What happened." });
  const services = { ...servicesWith({}), editCommands: { add: answer("done"), edit: answer("missing"), remove: answer("refused") } };
  const input = { config, scope, ctx, services };
  expect(await commandAddHandler.run(input)).toEqual({ ok: true, message: "What happened.", outputs: { name: "!rules" }, way: "path:done" });
  expect(await commandEditHandler.run(input)).toMatchObject({ ok: true, way: "path:missing" });
  expect(await commandRemoveHandler.run(input)).toMatchObject({ ok: true, way: "path:refused" });
  expect(asked).toEqual([[ctx.userId, "!Rules", text], [ctx.userId, "!Rules", text], [ctx.userId, "!Rules"]]);
});

test("every outcome has a way out on the step", () => {
  const waysOf = (type: string) => branchesOf({ type, config }).map((way) => way.kind);
  expect(waysOf("command.add")).toEqual(["path:done", "path:taken", "path:refused"]);
  expect(waysOf("command.edit")).toEqual(["path:done", "path:missing", "path:refused"]);
  expect(waysOf("command.remove")).toEqual(["path:done", "path:missing", "path:refused"]);
});
