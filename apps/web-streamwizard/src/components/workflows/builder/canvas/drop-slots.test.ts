import { expect, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { dropSlots, nearestSlot } from "./drop-slots";
import { layoutWorkflow } from "./layout";

function canvas() {
  const def = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.send_chat", { message: "hi" });
  const { nodes, edges } = layoutWorkflow(def.definition);
  return { chatId: def.nodeId, nodes, slots: dropSlots(nodes, edges) };
}

test("one slot per + : the edge between two steps and the add node under the last", () => {
  const { slots, chatId } = canvas();
  expect(slots.map((s) => s.at)).toEqual([
    { from: chatId, kind: "next" },
    { from: "trigger", kind: "next" },
  ]);
});

test("a drop near a + snaps to it; far away it lands nowhere", () => {
  const { slots, chatId } = canvas();
  const edgePlus = slots.find((s) => s.at.from === "trigger");
  const endPlus = slots.find((s) => s.at.from === chatId);
  if (!edgePlus || !endPlus) throw new Error("slots missing");
  expect(nearestSlot(slots, { x: edgePlus.x + 30, y: edgePlus.y - 20 })?.at).toEqual(edgePlus.at);
  expect(nearestSlot(slots, { x: endPlus.x - 40, y: endPlus.y + 50 })?.at).toEqual(endPlus.at);
  expect(nearestSlot(slots, { x: endPlus.x + 500, y: endPlus.y + 500 })).toBeNull();
});

test("the edge + sits between the two cards", () => {
  const { slots, nodes, chatId } = canvas();
  const trigger = nodes.find((n) => n.id === "trigger");
  const chat = nodes.find((n) => n.id === chatId);
  const edgePlus = slots.find((s) => s.at.from === "trigger");
  expect(edgePlus && trigger && chat && edgePlus.y > trigger.position.y + (trigger.height ?? 0) && edgePlus.y < chat.position.y).toBe(true);
});
