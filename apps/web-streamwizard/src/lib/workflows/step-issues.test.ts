import { expect, test } from "bun:test";
import { insertStep, definitionWithTrigger, renameStep, updateStepConfig } from "@repo/workflows/definition/edit";
import { stepIssues, withSavedIssues } from "./step-issues";

test("groups problems per step, without the step's own name in front", () => {
  const issues = stepIssues([
    { code: "invalid_config", message: '"Warn a chatter": Fill in "Reason".', nodeId: "a", field: "reason" },
    { code: "unreachable", message: "This step isn't connected.", nodeId: "a" },
    { code: "trigger_count", message: "Pick what starts this workflow." },
  ]);
  expect([...issues]).toEqual([["a", [{ message: 'Fill in "Reason".', field: "reason" }, { message: "This step isn't connected." }]]]);
});

const chat = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.send_chat", { message: "Hi" });
const gone = { code: "invalid_config" as const, message: "This channel is gone.", nodeId: chat.nodeId, field: "message" };

test("what only the server can see stays at its step until that step's settings change", () => {
  const saved = { issues: [gone], definition: chat.definition };
  expect(withSavedIssues([], saved, chat.definition)).toEqual([gone]);
  expect(withSavedIssues([], saved, renameStep(chat.definition, chat.nodeId, "Say hi"))).toEqual([gone]);
  expect(withSavedIssues([], saved, updateStepConfig(chat.definition, chat.nodeId, { message: "Hello" }))).toEqual([]);
  expect(withSavedIssues([], saved, definitionWithTrigger("twitch.raid"))).toEqual([]);
});

test("a problem the builder finds itself isn't listed twice", () => {
  expect(withSavedIssues([gone], { issues: [gone], definition: chat.definition }, chat.definition)).toEqual([gone]);
});
