import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { useWorkflowBuilderStore } from "./workflow-builder-store";

const store = () => useWorkflowBuilderStore.getState();

describe("dirty follows what was saved", () => {
  test("undoing back to the saved workflow is clean again", () => {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    expect(store().dirty).toBe(false);
    store().insertAt({ from: "trigger", kind: "next" }, "flow.wait");
    expect(store().dirty).toBe(true);
    store().undo();
    expect(store().dirty).toBe(false);
  });

  test("a name changed and changed back is clean; a save makes the current state the baseline", () => {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    store().setName("Raid!");
    expect(store().dirty).toBe(true);
    store().setName("Raid");
    expect(store().dirty).toBe(false);

    store().insertAt({ from: "trigger", kind: "next" }, "flow.wait");
    store().markSaved({ name: store().name, definition: store().definition });
    expect(store().dirty).toBe(false);
    store().undo();
    expect(store().dirty).toBe(true);
  });
});

test("a + aims the list and leaves the settings; picking a step selects it", () => {
  store().load("Raid", definitionWithTrigger("twitch.raid"));
  store().select("trigger");
  store().openPicker({ mode: "step", at: { from: "trigger", kind: "next" } });
  expect(store().selectedId).toBeNull();
  store().pick("flow.wait");
  expect(store().selectedId).not.toBeNull();
});

describe("a click adds a step only at a picked +", () => {
  test("with no + picked, a click adds nothing", () => {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    store().pick("twitch.shoutout");
    expect(store().definition.nodes).toHaveLength(1);
  });

  test("removing the step under the aimed + stops aiming, so the next click can't float a step", () => {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    store().openPicker({ mode: "step", at: { from: "trigger", kind: "next" } });
    store().pick("twitch.shoutout");
    const added = store().selectedId;
    expect(store().picker).toEqual({ mode: "step", at: { from: added ?? "", kind: "next" } });

    store().remove(added ?? "");
    expect(store().picker).toBeNull();
    store().pick("twitch.shoutout");
    expect(store().definition.nodes).toHaveLength(1);
    expect(store().definition.edges).toHaveLength(0);
  });
});

test("moving a card is one undo step and keeps it selected", () => {
  store().load("Raid", definitionWithTrigger("twitch.raid"));
  store().insertAt({ from: "trigger", kind: "next" }, "twitch.send_chat");
  const chat = store().selectedId ?? "";
  store().insertAt({ from: chat, kind: "next" }, "flow.wait");
  const wait = store().selectedId ?? "";
  const before = store().definition;

  store().move(chat, { from: wait, kind: "next" });
  expect(store().selectedId).toBe(chat);
  expect(store().definition.edges).toContainEqual({ from: wait, to: chat, kind: "next" });
  store().undo();
  expect(store().definition).toEqual(before);
});

describe("undo takes back the last thing the streamer did", () => {
  afterEach(() => setSystemTime());

  /** A raid workflow with a chat message step, and what its settings hold. */
  function openChat() {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    store().insertAt({ from: "trigger", kind: "next" }, "twitch.send_chat");
    const id = store().selectedId ?? "";
    return { id, step: () => store().definition.nodes.find((n) => n.id === id) };
  }

  /** Types a text letter by letter, 100 ms apart. */
  function typeText(text: string, set: (typed: string) => void) {
    for (let i = 1; i <= text.length; i++) {
      setSystemTime(new Date(Date.now() + 100));
      set(text.slice(0, i));
    }
  }

  test("a message typed after removing a step goes first, as one piece", () => {
    setSystemTime(new Date("2026-01-01T12:00:00Z"));
    const chat = openChat();
    store().insertAt({ from: chat.id, kind: "next" }, "flow.wait");
    const wait = store().selectedId ?? "";
    store().remove(wait);
    const message = chat.step()?.config.message;
    typeText("Thanks for the raid", (typed) => store().setConfig(chat.id, { ...chat.step()?.config, message: typed }));

    store().undo();
    expect(chat.step()?.config.message).toBe(message);
    expect(store().definition.nodes.some((n) => n.id === wait)).toBe(false);
    store().undo();
    expect(store().definition.nodes.some((n) => n.id === wait)).toBe(true);
  });

  test("another field, or a pause, starts a new entry", () => {
    setSystemTime(new Date("2026-01-01T12:00:00Z"));
    const chat = openChat();
    typeText("Hi", (typed) => store().rename(chat.id, typed));
    typeText("Raid!", (typed) => store().setName(typed));
    setSystemTime(new Date(Date.now() + 5000));
    store().setName("Raid!!");

    store().undo();
    expect(store().name).toBe("Raid!");
    store().undo();
    expect(store().name).toBe("Raid");
    expect(chat.step()?.label).toBe("Hi");
    store().undo();
    expect(chat.step()?.label).toBeUndefined();
  });

  test("typing right after an undo is a new entry", () => {
    setSystemTime(new Date("2026-01-01T12:00:00Z"));
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    store().setName("Raid 1");
    store().undo();
    store().setName("Raid 2");
    store().undo();
    expect(store().name).toBe("Raid");
    expect(store().dirty).toBe(false);
  });

  test("settings that stay the same are nothing to undo", () => {
    const chat = openChat();
    const entries = store().past.length;
    store().setConfig(chat.id, { ...chat.step()?.config });
    expect(store().past).toHaveLength(entries);
  });

  test("it keeps the last 50 entries", () => {
    setSystemTime(new Date("2026-01-01T12:00:00Z"));
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    for (let i = 1; i <= 60; i++) {
      setSystemTime(new Date(Date.now() + 5000));
      store().setName(`Raid ${i}`);
    }
    expect(store().past).toHaveLength(50);
    expect(store().past[0]?.name).toBe("Raid 10");
  });
});

test("an edit made while a save is on its way stays unsaved", () => {
  store().load("Raid", definitionWithTrigger("twitch.raid"));
  store().insertAt({ from: "trigger", kind: "next" }, "flow.wait");
  const sent = { name: store().name, definition: store().definition };
  // The streamer keeps typing before the save returns.
  store().setName("Raid thanks");
  store().markSaved(sent);
  expect(store().dirty).toBe(true);
  store().setName("Raid");
  expect(store().dirty).toBe(false);
});
