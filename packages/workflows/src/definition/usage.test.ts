import { describe, expect, test } from "bun:test";
import { definitionWithTrigger, insertStep, renameStep } from "./edit";
import { usesOfStep } from "./usage";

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
