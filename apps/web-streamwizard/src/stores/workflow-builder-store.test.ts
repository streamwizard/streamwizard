import { describe, expect, spyOn, test } from "bun:test";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { listFillsPhone, useWorkflowBuilderStore } from "./workflow-builder-store";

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

describe("on a phone the step list covers the canvas", () => {
  const openList = () => {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    expect(listFillsPhone(store())).toBe(false);
    store().openPicker({ mode: "step", at: { from: "trigger", kind: "next" } });
    expect(listFillsPhone(store())).toBe(true);
  };

  test("closing a new step's settings leads to the canvas, with the list still aimed after that step", () => {
    openList();
    store().pick("flow.wait");
    const added = store().selectedId;
    store().select(null);
    expect(listFillsPhone(store())).toBe(false);
    expect(store().picker).toEqual({ mode: "step", at: { from: added ?? "", kind: "next" } });
  });

  test("so does removing the new step, and closing the list without a pick", () => {
    openList();
    store().pick("flow.wait");
    store().remove(store().selectedId ?? "");
    expect(listFillsPhone(store())).toBe(false);

    openList();
    store().openPicker(null);
    expect(listFillsPhone(store())).toBe(false);
  });

  test("a changed trigger leads to the canvas too", () => {
    openList();
    store().openPicker({ mode: "trigger" });
    expect(listFillsPhone(store())).toBe(true);
    store().pick("twitch.follow");
    store().select(null);
    expect(listFillsPhone(store())).toBe(false);
  });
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

test("a new schedule starts in the streamer's own timezone; one saved in UTC stays in UTC", () => {
  const options = Intl.DateTimeFormat().resolvedOptions();
  const zone = spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...options, timeZone: "Europe/Amsterdam" });
  try {
    const saved = { schedule: { days: [1], time: "20:00", timeZone: "UTC" } };
    store().load("Weekly", definitionWithTrigger("flow.schedule", saved));
    store().select("trigger");
    store().insertAt({ from: "trigger", kind: "next" }, "twitch.schedule_stream");
    const added = store().definition.nodes.find((n) => n.id === store().selectedId);
    expect(added?.config).toMatchObject({ when: { days: [1], time: "20:00", timeZone: "Europe/Amsterdam" } });
    expect(store().definition.nodes.find((n) => n.id === "trigger")?.config).toEqual(saved);
  } finally {
    zone.mockRestore();
  }
});
