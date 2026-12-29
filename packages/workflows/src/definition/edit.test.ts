import { describe, expect, test } from "bun:test";
import { listSteps } from "../catalog/registry";
import { canMoveStep, definitionWithTrigger, insertPoints, insertStep, lastSlot, lostSteps, moveStep, removeStep, renameStep, setIfFails, setTrigger, stepNeighbours, type InsertPoint, updateStepConfig } from "./edit";
import { NodeIdSchema } from "./schema";
import { listVariables } from "./variables";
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

  test("a new step never gets a removed step's id, so a text that used the old one says its value is gone", () => {
    const first = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.lookup_viewer", { userId: "{{ event.from.id }}" });
    const said = insertStep(first.definition, { from: first.nodeId, kind: "next" }, "twitch.send_chat", { ...chat, message: `{{ steps.${first.nodeId}.name }}` });
    expect(validateDefinition(said.definition, LIMITS).issues).toEqual([]);
    const removed = removeStep(said.definition, first.nodeId);
    const second = insertStep(removed, { from: "trigger", kind: "next" }, "twitch.lookup_viewer", { userId: "{{ event.from.id }}" });
    expect(second.nodeId).not.toBe(first.nodeId);
    expect(validateDefinition(second.definition, LIMITS).issues.map((i) => [i.code, i.nodeId])).toEqual([["unknown_variable", said.nodeId]]);
  });

  test("every step type gets an id the stored format allows", () => {
    for (const step of listSteps().filter((s) => s.kind !== "trigger")) {
      expect(NodeIdSchema.safeParse(insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, step.type).nodeId).success).toBe(true);
    }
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

  test("the last step of a branch leaves an End there, moved or removed", () => {
    const { def, chatId } = chain();
    const cond = insertStep(def, { from: chatId, kind: "next" }, "flow.condition", {
      when: { all: [{ field: "event.viewers", op: "gte", value: 10 }] },
    });
    const yes = cond.definition.edges.find((e) => e.from === cond.nodeId && e.kind === "yes")?.to ?? "";
    for (const next of [removeStep(cond.definition, yes), moveStep(cond.definition, yes, { from: "trigger", kind: "next" })]) {
      const end = next.edges.find((e) => e.from === cond.nodeId && e.kind === "yes")?.to;
      expect(next.nodes.find((n) => n.id === end)?.type).toBe("flow.end");
      expect(validateDefinition(next, LIMITS).issues).toEqual([]);
    }
  });

  test("lostSteps: what goes along with a removed condition or an added End, without the step itself or an End", () => {
    const { def, chatId, waitId } = chain();
    const cond = insertStep(def, { from: chatId, kind: "next" }, "flow.condition");
    const onNo = insertStep(cond.definition, { from: cond.nodeId, kind: "no" }, "twitch.send_chat", chat);
    const removed = removeStep(onNo.definition, cond.nodeId);
    expect(lostSteps(onNo.definition, removed, cond.nodeId).map((n) => n.id)).toEqual([onNo.nodeId]);
    expect(lostSteps(def, removeStep(def, chatId), chatId)).toEqual([]);
    const ended = insertStep(def, { from: "trigger", kind: "next" }, "flow.end").definition;
    expect(lostSteps(def, ended).map((n) => n.id)).toEqual([chatId, waitId]);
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

test("a trigger starts with its step's own settings: a new schedule has its days and time", () => {
  const schedule = { days: [1, 2, 3, 4, 5], time: "20:00", timeZone: "UTC" };
  const { def } = chain();
  for (const d of [definitionWithTrigger("flow.schedule"), setTrigger(def, "flow.schedule"), setTrigger({ ...def, nodes: [], edges: [] }, "flow.schedule")]) {
    expect(d.nodes[0]).toEqual({ id: "trigger", type: "flow.schedule", config: { schedule } });
  }
  expect(validateDefinition(definitionWithTrigger("flow.schedule"), LIMITS).ok).toBe(true);
});

describe("Choose a path", () => {
  const atLeast = (n: number) => ({ all: [{ field: "event.viewers", op: "gte", value: n }] });
  const twoPaths = {
    paths: [
      { id: "p1", name: "50+", when: atLeast(50) },
      { id: "p2", name: "10+", when: atLeast(10) },
    ],
  };

  function withChooser() {
    const { def, chatId, waitId } = chain();
    const chooser = insertStep(def, { from: chatId, kind: "next" }, "flow.choose_path", twoPaths);
    return { def: chooser.definition, chooserId: chooser.nodeId, chatId, waitId };
  }

  test("what followed moves under Otherwise and every path starts at End", () => {
    const { def, chooserId, waitId } = withChooser();
    expect(def.edges).toContainEqual({ from: chooserId, to: waitId, kind: "otherwise" });
    for (const kind of ["path:p1", "path:p2"]) {
      const edge = def.edges.find((e) => e.from === chooserId && e.kind === kind);
      expect(def.nodes.find((n) => n.id === edge?.to)?.type).toBe("flow.end");
    }
    expect(validateDefinition(def, LIMITS).issues).toEqual([]);
  });

  test("a new step starts with one path, to be filled in", () => {
    const { def, chatId } = chain();
    const chooser = insertStep(def, { from: chatId, kind: "next" }, "flow.choose_path");
    const kinds = chooser.definition.edges.filter((e) => e.from === chooser.nodeId).map((e) => e.kind);
    expect(kinds.sort()).toEqual(["otherwise", "path:p1"]);
    expect(validateDefinition(chooser.definition, LIMITS).issues.map((i) => i.code)).toEqual(["invalid_config"]);
  });

  test("adding and removing a path adds and removes its branch; reordering keeps them", () => {
    const { def, chooserId } = withChooser();
    const under = insertStep(def, { from: chooserId, kind: "path:p2" }, "twitch.send_chat", chat);
    const added = updateStepConfig(under.definition, chooserId, {
      paths: [...twoPaths.paths, { id: "p3", name: "1+", when: atLeast(1) }],
    });
    expect(added.edges.some((e) => e.from === chooserId && e.kind === "path:p3")).toBe(true);
    expect(validateDefinition(added, LIMITS).issues).toEqual([]);

    const reordered = updateStepConfig(added, chooserId, { paths: [...twoPaths.paths].reverse() });
    expect(reordered.edges).toContainEqual({ from: chooserId, to: under.nodeId, kind: "path:p2" });
    expect(reordered.nodes.some((n) => n.id === under.nodeId)).toBe(true);

    const removed = updateStepConfig(reordered, chooserId, { paths: [twoPaths.paths[0]] });
    expect(removed.nodes.some((n) => n.id === under.nodeId)).toBe(false);
    expect(validateDefinition(removed, LIMITS).issues).toEqual([]);
  });

  test("removing it keeps Otherwise and drops the paths", () => {
    const { def, chooserId, chatId, waitId } = withChooser();
    const d = removeStep(def, chooserId);
    expect(d.edges).toContainEqual({ from: chatId, to: waitId, kind: "next" });
    expect(d.nodes.some((n) => n.type === "flow.end")).toBe(false);
  });

  test("an edge for a path that isn't there, or a missing path edge, fails validation", () => {
    const { def, chooserId } = withChooser();
    const stray = { ...def, edges: [...def.edges, { from: chooserId, to: "trigger", kind: "path:p9" as const }] };
    expect(validateDefinition(stray, LIMITS).issues.map((i) => i.code)).toContain("bad_edge");
    const missing = { ...def, edges: def.edges.filter((e) => e.kind !== "path:p1") };
    expect(validateDefinition(missing, LIMITS).issues.find((i) => i.code === "missing_branch")?.message).toBe('Add a step for "50+", or End.');
  });

  test("insertPoints: one per path and Otherwise", () => {
    const { def, chooserId } = withChooser();
    expect(insertPoints(def).filter((p) => p.from === chooserId).map((p) => p.kind)).toEqual(["path:p1", "path:p2", "otherwise"]);
  });
});

test("insertPoints: one per way out, none under End", () => {
  const { def } = chain();
  expect(insertPoints(def)).toHaveLength(3);
  const end = insertStep(def, { from: "trigger", kind: "next" }, "flow.end");
  expect(insertPoints(end.definition)).toEqual([{ from: "trigger", kind: "next" }]);
});

describe("renameStep", () => {
  test("names a step, its values say where they come from, and it still validates", () => {
    const { def, chatId } = chain();
    const named = renameStep(def, chatId, "Greet raider");
    expect(named.nodes.find((n) => n.id === chatId)?.label).toBe("Greet raider");
    expect(listVariables(named).find((v) => v.nodeId === chatId)?.source).toBe("Greet raider");
    expect(validateDefinition(named, LIMITS).ok).toBe(true);
  });

  test("keeps spaces while typing, trims on validate, and a blank name clears it", () => {
    const { def, chatId } = chain();
    const typing = renameStep(def, chatId, "Greet ");
    expect(typing.nodes.find((n) => n.id === chatId)?.label).toBe("Greet ");
    const checked = validateDefinition(typing, LIMITS);
    expect(checked.definition?.nodes.find((n) => n.id === chatId)?.label).toBe("Greet");
    expect("label" in (renameStep(typing, chatId, "  ").nodes.find((n) => n.id === chatId) ?? {})).toBe(false);
  });
});

describe("moveStep", () => {
  test("a step moves to another +: the step after it moves up, and it keeps its settings", () => {
    const { def, chatId, waitId } = chain();
    // trigger -> chat -> wait  becomes  trigger -> wait -> chat
    const moved = moveStep(def, chatId, { from: waitId, kind: "next" });
    expect(moved.edges).toContainEqual({ from: "trigger", to: waitId, kind: "next" });
    expect(moved.edges).toContainEqual({ from: waitId, to: chatId, kind: "next" });
    expect(moved.edges.filter((e) => e.from === chatId)).toEqual([]);
    expect(moved.nodes).toEqual(def.nodes);
    expect(validateDefinition(moved, LIMITS).ok).toBe(true);
  });

  test("a step moved to before the step whose value it uses needs another value", () => {
    const { def, chatId, waitId } = chain();
    const reply = insertStep(def, { from: waitId, kind: "next" }, "twitch.send_chat", { ...chat, message: `{{ steps.${chatId}.messageId }}` });
    expect(validateDefinition(reply.definition, LIMITS).ok).toBe(true);
    const moved = moveStep(reply.definition, reply.nodeId, { from: "trigger", kind: "next" });
    expect(validateDefinition(moved, LIMITS).issues.map((i) => [i.code, i.nodeId])).toEqual([["unknown_variable", reply.nodeId]]);
  });

  test("into a branch, before what was there", () => {
    const { def, chatId } = chain();
    const cond = insertStep(def, { from: chatId, kind: "next" }, "flow.condition", {
      when: { all: [{ field: "event.viewers", op: "gte", value: 10 }] },
    });
    const noEnd = cond.definition.edges.find((e) => e.from === cond.nodeId && e.kind === "no")?.to ?? "";
    const moved = moveStep(cond.definition, chatId, { from: cond.nodeId, kind: "no" });
    expect(moved.edges).toContainEqual({ from: "trigger", to: cond.nodeId, kind: "next" });
    expect(moved.edges).toContainEqual({ from: cond.nodeId, to: chatId, kind: "no" });
    expect(moved.edges).toContainEqual({ from: chatId, to: noEnd, kind: "next" });
    expect(validateDefinition(moved, LIMITS).ok).toBe(true);
  });

  test("the trigger, End and a drop on its own place or under itself stay put", () => {
    const { def, chatId } = chain();
    expect(moveStep(def, "trigger", { from: chatId, kind: "next" })).toBe(def);
    expect(moveStep(def, chatId, { from: chatId, kind: "next" })).toBe(def);
    expect(moveStep(def, chatId, { from: "trigger", kind: "next" })).toBe(def);
    const end = insertStep(def, { from: chatId, kind: "next" }, "flow.end");
    expect(canMoveStep(end.definition, end.nodeId)).toBe(false);
  });

  const viewers = { when: { all: [{ field: "event.viewers", op: "gte", value: 10 }] } };

  test("a condition moves with its branches; what was at the + goes on at the end of Yes", () => {
    const { def, chatId, waitId } = chain();
    // trigger -> chat -> wait -> Only if (Yes: End, No: End)
    const cond = insertStep(def, { from: waitId, kind: "next" }, "flow.condition", viewers);
    const noEnd = cond.definition.edges.find((e) => e.from === cond.nodeId && e.kind === "no")?.to;
    const moved = moveStep(cond.definition, cond.nodeId, { from: "trigger", kind: "next" });
    // trigger -> Only if (Yes: chat -> wait, No: End)
    expect(moved.edges).toContainEqual({ from: "trigger", to: cond.nodeId, kind: "next" });
    expect(moved.edges).toContainEqual({ from: cond.nodeId, to: chatId, kind: "yes" });
    expect(moved.edges).toContainEqual({ from: chatId, to: waitId, kind: "next" });
    expect(moved.edges).toContainEqual({ from: cond.nodeId, to: noEnd ?? "", kind: "no" });
    expect(moved.edges.filter((e) => e.from === waitId)).toEqual([]);
    expect(moved.nodes.filter((n) => n.type === "flow.end")).toHaveLength(1);
    expect(validateDefinition(moved, LIMITS).ok).toBe(true);
  });

  test("a condition leaving another's branch leaves an End there, and can't drop into its own branches", () => {
    const { def, chatId } = chain();
    const outer = insertStep(def, { from: chatId, kind: "next" }, "flow.condition", viewers);
    const inner = insertStep(outer.definition, { from: outer.nodeId, kind: "no" }, "flow.condition", viewers);
    expect(moveStep(inner.definition, inner.nodeId, { from: inner.nodeId, kind: "yes" })).toBe(inner.definition);

    const moved = moveStep(inner.definition, inner.nodeId, { from: "trigger", kind: "next" });
    const outerNo = moved.edges.find((e) => e.from === outer.nodeId && e.kind === "no")?.to;
    expect(moved.nodes.find((n) => n.id === outerNo)?.type).toBe("flow.end");
    expect(moved.edges).toContainEqual({ from: "trigger", to: inner.nodeId, kind: "next" });
    expect(validateDefinition(moved, LIMITS).ok).toBe(true);
  });
});

describe("move up and down", () => {
  const line = () => {
    let def = definitionWithTrigger("twitch.raid");
    const ids: string[] = [];
    for (const type of ["flow.wait", "twitch.shoutout", "flow.condition"]) {
      const added = insertStep(def, { from: ids.at(-1) ?? "trigger", kind: "next" }, type);
      def = added.definition;
      ids.push(added.nodeId);
    }
    return { def, ids: ids as [string, string, string] };
  };

  test("swaps with the step above or below, and stops at the ends", () => {
    const { def, ids } = line();
    const [first, second, last] = ids;
    expect(stepNeighbours(def, first)).toEqual({ up: null, down: { from: second, kind: "next" } });
    const swapped = moveStep(def, first, stepNeighbours(def, first).down as InsertPoint);
    expect(swapped.edges).toContainEqual({ from: "trigger", to: second, kind: "next" });
    expect(swapped.edges).toContainEqual({ from: second, to: first, kind: "next" });
    expect(moveStep(def, second, stepNeighbours(def, second).up as InsertPoint).edges).toContainEqual({ from: "trigger", to: second, kind: "next" });
    // Past a check a step goes on its Yes branch; the check itself only moves up.
    expect(stepNeighbours(def, second).down).toEqual({ from: last, kind: "yes" });
    expect(stepNeighbours(def, last)).toEqual({ up: { from: first, kind: "next" }, down: null });
    expect(stepNeighbours(def, "trigger")).toEqual({ up: null, down: null });
  });
});

test("picking the same trigger again keeps its settings", () => {
  const def = definitionWithTrigger("twitch.chat_message", { command: "!hi" });
  expect(setTrigger(def, "twitch.chat_message")).toBe(def);
  expect(setTrigger(def, "twitch.raid").nodes[0]?.config).toEqual({});
});

test("a step can let the run go on when it fails, and stopping is the default again", () => {
  const { def, chatId } = chain();
  const goesOn = setIfFails(def, chatId, "go_on");
  const checked = validateDefinition(goesOn, LIMITS);
  expect(checked.ok).toBe(true);
  expect(checked.definition?.nodes.find((n) => n.id === chatId)?.ifFails).toBe("go_on");
  // Moving or renaming the step keeps it.
  expect(renameStep(goesOn, chatId, "Hi").nodes.find((n) => n.id === chatId)?.ifFails).toBe("go_on");
  expect(setIfFails(goesOn, chatId, "stop")).toEqual(def);
});

test("lastSlot is under the last step, and nowhere once the workflow splits or ends", () => {
  const { def, waitId } = chain();
  expect(lastSlot(definitionWithTrigger("twitch.raid"))).toEqual({ from: "trigger", kind: "next" });
  expect(lastSlot(def)).toEqual({ from: waitId, kind: "next" });
  for (const type of ["flow.condition", "flow.end"]) expect(lastSlot(insertStep(def, { from: waitId, kind: "next" }, type).definition)).toBeNull();
});
