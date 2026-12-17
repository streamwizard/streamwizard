import { describe, expect, test } from "bun:test";
import { definitionWithTrigger, insertPoints, insertStep, removeStep, setTrigger } from "./edit";
import { validateDefinition } from "./validate";

const LIMITS = { maxSteps: 20 };
const chat = { message: "hi", sendAs: "bot" };

function chain() {
  let def = definitionWithTrigger("twitch.raid");
  const a = insertStep(def, { from: "trigger", kind: "next" }, "twitch.send_chat", chat);
  def = a.definition;
  const b = insertStep(def, { from: a.nodeId, kind: "next" }, "flow.wait", { seconds: 5 });
  return { def: b.definition, chatId: a.nodeId, waitId: b.nodeId };
}

describe("insertStep", () => {
  test("an action goes between two steps", () => {
    const { def, chatId, waitId } = chain();
    const mid = insertStep(def, { from: chatId, kind: "next" }, "twitch.send_chat", chat);
    const d = mid.definition;
    expect(d.edges).toContainEqual({ from: chatId, to: mid.nodeId, kind: "next" });
    expect(d.edges).toContainEqual({ from: mid.nodeId, to: waitId, kind: "next" });
    expect(validateDefinition(d, LIMITS).ok).toBe(true);
  });

  test("a condition keeps what followed on Yes and ends No, so it validates once filled in", () => {
    const { def, chatId, waitId } = chain();
    const cond = insertStep(def, { from: chatId, kind: "next" }, "flow.condition", {
      when: { all: [{ field: "event.viewers", op: "gte", value: 10 }] },
    });
    const d = cond.definition;
    expect(d.edges).toContainEqual({ from: cond.nodeId, to: waitId, kind: "yes" });
    const no = d.edges.find((e) => e.from === cond.nodeId && e.kind === "no");
    expect(d.nodes.find((n) => n.id === no?.to)?.type).toBe("flow.end");
    expect(validateDefinition(d, LIMITS).issues).toEqual([]);
  });

  test("End drops what came after it", () => {
    const { def, chatId, waitId } = chain();
    const end = insertStep(def, { from: chatId, kind: "next" }, "flow.end");
    expect(end.definition.nodes.some((n) => n.id === waitId)).toBe(false);
    expect(validateDefinition(end.definition, LIMITS).ok).toBe(true);
  });

  test("new ids never collide", () => {
    const { def } = chain();
    const ids = def.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("removeStep", () => {
  test("the next step moves up", () => {
    const { def, chatId, waitId } = chain();
    const d = removeStep(def, chatId);
    expect(d.edges).toEqual([{ from: "trigger", to: waitId, kind: "next" }]);
  });

  test("a condition keeps Yes and drops No", () => {
    const { def, chatId, waitId } = chain();
    const cond = insertStep(def, { from: chatId, kind: "next" }, "flow.condition", {
      when: { all: [{ field: "event.viewers", op: "gte", value: 10 }] },
    });
    const d = removeStep(cond.definition, cond.nodeId);
    expect(d.edges).toContainEqual({ from: chatId, to: waitId, kind: "next" });
    expect(d.nodes.some((n) => n.type === "flow.end")).toBe(false);
    expect(validateDefinition(d, LIMITS).ok).toBe(true);
  });

  test("the trigger stays", () => {
    const { def } = chain();
    expect(removeStep(def, "trigger")).toBe(def);
  });
});

test("setTrigger swaps the start and keeps the steps", () => {
  const { def } = chain();
  const d = setTrigger(def, "twitch.follow");
  expect(d.nodes[0]).toEqual({ id: "trigger", type: "twitch.follow", config: {} });
  expect(d.edges).toEqual(def.edges);
});

test("insertPoints: one per way out, none under End", () => {
  const { def } = chain();
  expect(insertPoints(def)).toHaveLength(3);
  const end = insertStep(def, { from: "trigger", kind: "next" }, "flow.end");
  expect(insertPoints(end.definition)).toEqual([{ from: "trigger", kind: "next" }]);
});
