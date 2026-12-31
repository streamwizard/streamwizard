import { describe, expect, test } from "bun:test";
import { definitionWithTrigger, insertStep, renameStep } from "./edit";
import { neededFromFailed, usesOfStep, usesValue } from "./usage";

describe("usesValue", () => {
  const joined = (type: string, config: Record<string, unknown>) =>
    insertStep(definitionWithTrigger("discord.member_joined"), { from: "trigger", kind: "next" }, type, config).definition;

  test("sees a value in a text and in a check", () => {
    expect(usesValue(joined("twitch.send_chat", { message: "{{ event.member.name }} came from {{ event.invite.name | \"somewhere\" }}", sendAs: "bot" }), "event.invite")).toBe(true);
    expect(usesValue(joined("flow.condition", { when: { all: [{ field: "event.invite.name", op: "eq", value: "Instagram" }] } }), "event.invite")).toBe(true);
  });

  test("not another value, or a text that only looks like it", () => {
    expect(usesValue(joined("twitch.send_chat", { message: "event.invite.name {{ event.member.name }}", sendAs: "bot" }), "event.invite")).toBe(false);
    expect(usesValue(null, "event.invite")).toBe(false);
  });
});

describe("usesOfStep", () => {
  test("finds the trigger's values in later text and conditions, by setting", () => {
    let def = definitionWithTrigger("twitch.raid");
    const check = insertStep(def, { from: "trigger", kind: "next" }, "flow.condition", {
      when: { all: [{ field: "event.viewers", op: "gte", value: 10 }] },
    });
    def = check.definition;
    const chat = insertStep(def, { from: check.nodeId, kind: "yes" }, "twitch.send_chat", { message: "Hi {{ event.from.name }}", sendAs: "bot" });
    def = renameStep(chat.definition, chat.nodeId, "Greet");
    expect(usesOfStep(def, "trigger")).toEqual([
      { nodeId: check.nodeId, stepName: "Only if", setting: "Continue down Yes when", path: "event.viewers", valueLabel: "Viewer count" },
      { nodeId: chat.nodeId, stepName: "Greet", setting: "Message", path: "event.from.name", valueLabel: "Raider's name" },
    ]);
  });

  test("an action's values used by a later step; none when nobody uses them", () => {
    let def = definitionWithTrigger("twitch.raid");
    const first = insertStep(def, { from: "trigger", kind: "next" }, "twitch.send_chat", { message: "hi", sendAs: "bot" });
    def = first.definition;
    expect(usesOfStep(def, first.nodeId)).toEqual([]);
    const second = insertStep(def, { from: first.nodeId, kind: "next" }, "twitch.send_chat", {
      message: `id {{ steps.${first.nodeId}.messageId }}`,
      sendAs: "bot",
    });
    expect(usesOfStep(second.definition, first.nodeId).map((u) => [u.nodeId, u.setting, u.valueLabel])).toEqual([
      [second.nodeId, "Message", "Sent message id"],
    ]);
  });
});

describe("neededFromFailed", () => {
  const start = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.create_clip");
  const link = (fallback = "") => `{{ steps.${start.nodeId}.clipUrl${fallback} }}`;
  function needs(type: string, config: Record<string, unknown>, failed = [start.nodeId]) {
    const { definition, nodeId } = insertStep(start.definition, { from: start.nodeId, kind: "next" }, type, config);
    const node = definition.nodes.find((n) => n.id === nodeId);
    return node ? (neededFromFailed(definition, node, failed)?.path ?? null) : null;
  }
  const chat = (message: string) => ({ message, sendAs: "bot" });

  test("a value of the failed step, also inside a longer text or an embed", () => {
    expect(needs("twitch.send_chat", chat(`Here's the clip: ${link()}`))).toBe(`steps.${start.nodeId}.clipUrl`);
    expect(needs("discord.webhook_post", { content: "", embed: { description: `Watch ${link()}` } })).toBe(`steps.${start.nodeId}.clipUrl`);
  });

  test("not when it has a fallback, isn't used, or its step worked", () => {
    expect(needs("twitch.send_chat", chat(`Clip: ${link(' | "soon"')}`))).toBeNull();
    expect(needs("twitch.send_chat", chat("Thanks {{ event.from.name }}"))).toBeNull();
    expect(needs("twitch.send_chat", chat(link()), [])).toBeNull();
    // An empty fallback is none.
    expect(needs("twitch.send_chat", chat(`Clip: ${link(' | " "')}`))).not.toBeNull();
    // Once with and once without: the text would still have a hole.
    expect(needs("twitch.send_chat", chat(`${link(' | "soon"')} ${link()}`))).not.toBeNull();
  });
});
