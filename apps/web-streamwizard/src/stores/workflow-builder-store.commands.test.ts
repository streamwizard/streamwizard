import { beforeEach, expect, test } from "bun:test";
import { CommandSchema } from "@repo/commands/schema";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { NEW_COMMAND_KEY, newEdit, savedEdit, unsavedCommands } from "@/lib/workflows/command-edits";
import { useWorkflowBuilderStore } from "./workflow-builder-store";

const WORKFLOW = "11111111-1111-4111-8111-111111111111";
const store = () => useWorkflowBuilderStore.getState();
const hype = savedEdit("hype", CommandSchema.parse({ names: ["hype"], answer: null, startsWorkflow: true, workflowId: WORKFLOW }), null);
const rename = (name: string) => store().editCommand("hype", hype, (now) => ({ ...now, name }));

beforeEach(() => store().load("Hype", definitionWithTrigger("command.used")));

test("a changed command is unsaved, and undo takes it back", () => {
  rename("boom");
  expect(unsavedCommands(store())).toHaveLength(1);
  // The workflow itself is as it was.
  expect(store().dirty).toBe(false);
  store().undo();
  expect(unsavedCommands(store())).toEqual([]);
});

test("typing a name is one undo, and another setting is the next", () => {
  rename("b");
  rename("bo");
  store().editCommand("hype", hype, (now) => ({ ...now, onDiscord: !now.onDiscord }));
  expect(store().past).toHaveLength(2);
  store().editCommand("hype", hype, (now) => ({ ...now }));
  expect(store().past).toHaveLength(2);
});

test("a saved new command is known by its id, and what was typed during the save stays unsaved", () => {
  const edit = newEdit(WORKFLOW);
  store().editCommand(NEW_COMMAND_KEY, edit, (now) => ({ ...now, name: "boom" }));
  const sent = store().commandEdits[NEW_COMMAND_KEY]!.draft;
  store().editCommand(NEW_COMMAND_KEY, edit, (now) => ({ ...now, aliases: ["bam"] }));
  store().commandSaved(NEW_COMMAND_KEY, "boom-id", sent, null);
  expect(store().openCommand).toBe("boom-id");
  expect(unsavedCommands(store())).toMatchObject([["boom-id", { id: "boom-id", draft: { name: "boom", aliases: ["bam"] } }]]);
});

test("undo skips what was saved, and goes on with the workflow", () => {
  store().setName("Hype train");
  rename("boom");
  store().commandSaved("hype", "hype", store().commandEdits.hype!.draft, null);
  store().undo();
  expect(store().name).toBe("Hype");
  expect(store().past).toEqual([]);
});

test("a refused command opens with what is wrong, until it is changed", () => {
  rename("");
  store().select(null);
  store().commandRefused("hype", { name: "Type a name." });
  expect(store()).toMatchObject({ openCommand: "hype", selectedId: "trigger" });
  rename("boom");
  expect(store().commandErrors).toEqual({});
});

test("a dropped command doesn't come back", () => {
  store().editCommand(NEW_COMMAND_KEY, newEdit(WORKFLOW), (now) => ({ ...now, name: "boom" }));
  store().dropCommand(NEW_COMMAND_KEY);
  expect(store()).toMatchObject({ commandEdits: {}, past: [] });
});

test("nothing to save while something else starts the workflow", () => {
  rename("boom");
  useWorkflowBuilderStore.setState({ definition: definitionWithTrigger("twitch.raid") });
  expect(unsavedCommands(store())).toEqual([]);
});
