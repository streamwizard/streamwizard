import { beforeEach, expect, mock, test } from "bun:test";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

let shown: { id: number; undo: () => void }[] = [];
let dismissed: unknown[] = [];

// Spread the real exports: bun shares module mocks across test files.
const real = await import("sonner");
const toast = Object.assign(
  (_message: string, options: { action: { onClick: () => void } }) => {
    const id = shown.length + 1;
    shown.push({ id, undo: options.action.onClick });
    return id;
  },
  real.toast,
  { dismiss: (id: unknown) => dismissed.push(id) },
);
mock.module("sonner", () => ({ ...real, toast }));

const { removeStepWithUndo } = await import("./remove-step");

const store = () => useWorkflowBuilderStore.getState();
const has = (id: string) => store().definition.nodes.some((n) => n.id === id);

/** Raid, chat message, wait. */
function open() {
  store().load("Raid", definitionWithTrigger("twitch.raid"));
  store().insertAt({ from: "trigger", kind: "next" }, "twitch.send_chat");
  const chat = store().selectedId ?? "";
  store().insertAt({ from: chat, kind: "next" }, "flow.wait");
  return { chat, wait: store().selectedId ?? "" };
}

beforeEach(() => {
  shown = [];
  dismissed = [];
});

test("the toast's Undo brings the removed step back", () => {
  const { wait } = open();
  removeStepWithUndo(wait);
  expect(has(wait)).toBe(false);
  expect(dismissed).toEqual([]);
  shown[0]?.undo();
  expect(has(wait)).toBe(true);
});

test("once something else changed the toast goes away, and its Undo leaves that change alone", () => {
  const { chat, wait } = open();
  removeStepWithUndo(wait);
  store().rename(chat, "Say thanks");
  expect(dismissed).toEqual([1]);
  shown[0]?.undo();
  expect(store().definition.nodes.find((n) => n.id === chat)?.label).toBe("Say thanks");
  expect(has(wait)).toBe(false);
});

test("a second removal takes over from the first, and selecting a step changes nothing", () => {
  const { chat, wait } = open();
  removeStepWithUndo(wait);
  store().select(chat);
  expect(dismissed).toEqual([]);
  removeStepWithUndo(chat);
  expect(dismissed).toEqual([1]);
  shown[0]?.undo();
  expect(has(chat)).toBe(false);
  shown[1]?.undo();
  expect(has(chat)).toBe(true);
  expect(has(wait)).toBe(false);
});

test("removing a condition with steps on No asks first, and nothing goes until that's confirmed", () => {
  open();
  store().insertAt({ from: "trigger", kind: "next" }, "flow.condition");
  const condition = store().selectedId ?? "";
  store().insertAt({ from: condition, kind: "no" }, "flow.wait");
  removeStepWithUndo(condition);
  expect(store().losing).toMatchObject({ why: "remove", count: 1 });
  expect(has(condition)).toBe(true);
  expect(shown).toEqual([]);
  store().losing?.onConfirm();
  expect(has(condition)).toBe(false);
  shown[0]?.undo();
  expect(has(condition)).toBe(true);
});
