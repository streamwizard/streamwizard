import { expect, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { layoutWorkflow } from "./layout";

test("every step is placed, each open branch gets an add node, and the trigger sits on top", () => {
  let def = definitionWithTrigger("twitch.raid");
  const cond = insertStep(def, { from: "trigger", kind: "next" }, "flow.condition", {
    when: { all: [{ field: "event.viewers", op: "gte", value: 10 }] },
  });
  def = cond.definition;
  const { nodes, edges } = layoutWorkflow(def);
  expect(nodes.filter((n) => n.type === "step")).toHaveLength(def.nodes.length);
  expect(nodes.some((n) => n.type === "add")).toBe(false);
  expect(edges.filter((e) => e.type === "insert")).toHaveLength(def.edges.length);
  const top = Math.min(...nodes.map((n) => n.position.y));
  expect(nodes.find((n) => n.id === "trigger")?.position.y).toBe(top);

  const tail = layoutWorkflow(definitionWithTrigger("twitch.raid"));
  expect(tail.nodes.map((n) => n.type)).toEqual(["step", "add"]);
});
