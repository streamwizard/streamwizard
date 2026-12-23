import { expect, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "./edit";
import { usedStepTypes } from "./graph";

test("the used step types leave out the trigger, End, doubles and types the catalog doesn't know", () => {
  const start = { from: "trigger", kind: "next" } as const;
  const one = insertStep(definitionWithTrigger("twitch.raid"), start, "twitch.send_chat", { message: "Hi" }).definition;
  const two = insertStep(one, start, "twitch.send_chat", { message: "Hello" }).definition;
  const definition = insertStep(two, start, "flow.wait", {}).definition;
  const odd = { id: "odd", type: "whatever someone typed", config: {} };
  const end = { id: "end", type: "flow.end", config: {} };
  expect(usedStepTypes({ ...definition, nodes: [...definition.nodes, odd, end] })).toEqual(["flow.wait", "twitch.send_chat"]);
});
