import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { listOverCanvas, useWorkflowBuilderStore } from "./workflow-builder-store";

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
    expect(listOverCanvas(store())).toBe(false);
    store().openPicker({ mode: "step", at: { from: "trigger", kind: "next" } });
    expect(listOverCanvas(store())).toBe(true);
  };

  test("closing a new step's settings leads to the canvas, with the list still aimed after that step", () => {
    openList();
    store().pick("flow.wait");
    const added = store().selectedId;
    store().select(null);
    expect(listOverCanvas(store())).toBe(false);
    expect(store().picker).toEqual({ mode: "step", at: { from: added ?? "", kind: "next" } });
  });

  test("so does removing the new step, and closing the list without a pick", () => {
    openList();
    store().pick("flow.wait");
    store().remove(store().selectedId ?? "");
    expect(listOverCanvas(store())).toBe(false);

    openList();
    store().openPicker(null);
    expect(listOverCanvas(store())).toBe(false);
  });

  test("a changed trigger leads to the canvas too", () => {
    openList();
    store().openPicker({ mode: "trigger" });
    expect(listOverCanvas(store())).toBe(true);
    store().pick("twitch.follow");
    store().select(null);
    expect(listOverCanvas(store())).toBe(false);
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

describe("an edit that takes other steps away asks first", () => {
  /** Raid, chat message, wait. */
  const line = () => {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    store().insertAt({ from: "trigger", kind: "next" }, "twitch.send_chat");
    const chat = store().selectedId ?? "";
    store().insertAt({ from: chat, kind: "next" }, "flow.wait");
    return chat;
  };

  test("End in the middle of a line waits for an OK; at the end of one it doesn't", () => {
    line();
    const before = store().definition;
    store().insertAt({ from: "trigger", kind: "next" }, "flow.end");
    expect(store().losing).toMatchObject({ why: "end", count: 2 });
    expect(store().definition).toBe(before);
    store().losing?.onConfirm();
    expect(store().definition.nodes).toHaveLength(2);

    const chat = line();
    const wait = store().definition.nodes.find((n) => n.type === "flow.wait")?.id ?? chat;
    store().insertAt({ from: wait, kind: "next" }, "flow.end");
    expect(store().losing).toBeNull();
    expect(store().definition.nodes).toHaveLength(4);
  });

  test("taking away a path with a step on it asks; an empty one just goes", () => {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    store().insertAt({ from: "trigger", kind: "next" }, "flow.random_split");
    const split = store().definition.nodes.find((n) => n.type === "flow.random_split");
    const paths = split?.config.paths as { id: string }[];
    const three = [...paths, { id: "extra", name: "Third", weight: 1 }];
    store().setConfig(split?.id ?? "", { paths: three });
    store().setConfig(split?.id ?? "", { paths });
    expect(store().losing).toBeNull();

    store().setConfig(split?.id ?? "", { paths: three });
    store().insertAt({ from: split?.id ?? "", kind: "path:extra" }, "flow.wait");
    store().setConfig(split?.id ?? "", { paths });
    expect(store().losing).toMatchObject({ why: "path", count: 1 });
    expect(store().definition.nodes.some((n) => n.type === "flow.wait")).toBe(true);
  });

  test("so does no longer going another way when a step fails", () => {
    const chat = line();
    store().setIfFails(chat, "other_way");
    store().setIfFails(chat, "stop");
    expect(store().losing).toBeNull();

    store().setIfFails(chat, "other_way");
    store().insertAt({ from: chat, kind: "failed" }, "flow.wait");
    store().setIfFails(chat, "stop");
    expect(store().losing).toMatchObject({ why: "path", count: 1 });
    store().losing?.onConfirm();
    expect(store().definition.edges.some((e) => e.kind === "failed")).toBe(false);
  });
});

test("a workflow started from nothing gets the streamer's timezone, and a picked one can be undone", () => {
  store().load("New", { schemaVersion: 1, nodes: [], edges: [] });
  store().pick("twitch.raid");
  expect(store().definition.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  store().setTimeZone("Asia/Tokyo");
  expect(store()).toMatchObject({ dirty: true, definition: { timeZone: "Asia/Tokyo" } });
  store().undo();
  expect(store().definition.timeZone).not.toBe("Asia/Tokyo");
});

test("another forum empties the tags of the old one, and the same forum keeps them", () => {
  store().load("Raid", definitionWithTrigger("twitch.raid"));
  store().openPicker({ mode: "step", at: { from: "trigger", kind: "next" } });
  store().pick("discord.create_forum_post");
  const id = store().selectedId ?? "";
  const config = () => store().definition.nodes.find((node) => node.id === id)?.config;
  store().changeSetting(id, "channelId", () => "100000000000000301");
  store().changeSetting(id, "tagIds", () => ["400000000000000001"]);
  store().changeSetting(id, "channelId", () => "100000000000000301");
  store().changeSetting(id, "title", () => "Hi");
  expect(config()).toMatchObject({ channelId: "100000000000000301", tagIds: ["400000000000000001"], title: "Hi" });
  store().changeSetting(id, "channelId", () => "100000000000000302");
  expect(config()).toMatchObject({ channelId: "100000000000000302", title: "Hi" });
  expect(config()).not.toHaveProperty("tagIds");
});
