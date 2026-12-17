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

test("branches sit left to right in their own order: Yes before No, paths as checked, Otherwise last", () => {
  const atLeast = (n: number) => ({ all: [{ field: "event.viewers", op: "gte", value: n }] });
  const base = definitionWithTrigger("twitch.raid");
  const chat = insertStep(base, { from: "trigger", kind: "next" }, "twitch.send_chat", { message: "hi" });
  const chooser = insertStep(chat.definition, { from: "trigger", kind: "next" }, "flow.choose_path", {
    paths: [
      { id: "a", name: "50+", when: atLeast(50) },
      { id: "b", name: "10+", when: atLeast(10) },
      { id: "c", name: "1+", when: atLeast(1) },
    ],
  });
  const { edges, nodes } = layoutWorkflow(chooser.definition);
  const xOf = (label: string) => {
    const edge = edges.find((e) => e.source === chooser.nodeId && e.data?.label === label);
    return nodes.find((n) => n.id === edge?.target)?.position.x ?? Number.NaN;
  };
  expect(xOf("50+")).toBeLessThan(xOf("10+"));
  expect(xOf("10+")).toBeLessThan(xOf("1+"));
  expect(xOf("1+")).toBeLessThan(xOf("Otherwise"));

  const cond = insertStep(base, { from: "trigger", kind: "next" }, "flow.condition", { when: atLeast(10) });
  const yesNo = layoutWorkflow(cond.definition);
  const at = (label: string) =>
    yesNo.nodes.find((n) => n.id === yesNo.edges.find((e) => e.source === cond.nodeId && e.data?.label === label)?.target)?.position.x ?? Number.NaN;
  expect(at("Yes")).toBeLessThan(at("No"));
});
