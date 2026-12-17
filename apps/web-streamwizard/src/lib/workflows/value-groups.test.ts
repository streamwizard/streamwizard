import { expect, test } from "bun:test";
import { definitionWithTrigger, insertStep, renameStep } from "@repo/workflows/definition/edit";
import { listVariables, pickableVariables } from "@repo/workflows/definition/variables";
import { groupedValueOptions, groupVariables } from "./value-groups";

function chatCommandWorkflow() {
  const base = definitionWithTrigger("twitch.chat_message", { command: "!test" });
  return insertStep(base, { from: "trigger", kind: "next" }, "twitch.send_chat", { message: "hi" }).definition;
}

test("one group per step, headed like its card, the trigger first, then time and date and random", () => {
  const def = chatCommandWorkflow();
  const groups = groupVariables(pickableVariables(listVariables(def)), def);
  expect(groups.map((g) => g.heading)).toEqual(["When someone types !test", "Send chat message: hi", "Time and date", "Random"]);
  expect(groups[0]?.variables.map((v) => v.label)).toEqual(["Chatter's name", "Command", "Text after the command", "Message text"]);
  expect(groups[2]?.variables.map((v) => v.label)).toEqual(["Today's date", "Current time", "Day of the week"]);
});

test("a step's heading shows its values by name, like its card", () => {
  const base = definitionWithTrigger("twitch.chat_message", { command: "!test" });
  const def = insertStep(base, { from: "trigger", kind: "next" }, "twitch.send_chat", { message: "hi {{ event.user.name }}" }).definition;
  const headings = groupVariables(listVariables(def), def).map((g) => g.heading);
  expect(headings).toContain("Send chat message: hi Chatter's name");
});

test("filtered values keep only the groups that still have some", () => {
  const def = chatCommandWorkflow();
  const date = listVariables(def).filter((v) => v.path === "global.date");
  expect(groupedValueOptions(date, def)).toEqual([{ value: "global.date", label: "Today's date", group: "Time and date" }]);
});

test("a named step heads its group by its name", () => {
  const base = definitionWithTrigger("twitch.chat_message", { command: "!test" });
  const { definition, nodeId } = insertStep(base, { from: "trigger", kind: "next" }, "twitch.send_chat", { message: "hi" });
  const def = renameStep(definition, nodeId, "Say hi");
  expect(groupVariables(listVariables(def), def).map((g) => g.heading)).toContain("Say hi");
});
