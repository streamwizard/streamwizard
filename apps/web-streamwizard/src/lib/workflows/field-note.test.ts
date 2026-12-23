import { expect, test } from "bun:test";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { fieldNote } from "./field-note";

test("waiting for the same person says it means anyone when the trigger has none", () => {
  const note = (trigger: string, value: string) => fieldNote(definitionWithTrigger(trigger), "flow.wait_for", "who", value);
  expect(note("flow.schedule", "same")).toBe('"On a schedule" has no person, so this waits for anyone.');
  expect(note("twitch.raid", "same")).toBeNull();
  expect(note("flow.schedule", "anyone")).toBeNull();
});
