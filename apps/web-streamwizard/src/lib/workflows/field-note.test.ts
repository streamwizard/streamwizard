import { expect, test } from "bun:test";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { fieldNote } from "./field-note";

const note = (trigger: string, value: string, event = "stream.chat_message") =>
  fieldNote(definitionWithTrigger(trigger), { stepType: "flow.wait_for", field: "who", value, config: { event } });

test("waiting for the same person says it means anyone when the trigger has none", () => {
  expect(note("flow.schedule", "same")).toBe('"On a schedule" has no person, so this waits for anyone.');
  expect(note("twitch.raid", "same")).toBeNull();
  expect(note("flow.schedule", "anyone")).toBeNull();
});

test("waiting for the same person on the other platform says they need connected accounts", () => {
  const button = "discord.button_clicked";
  expect(note("twitch.raid", "same", button)).toStartWith("Coming from Twitch and waiting in Discord? They need to have connected their accounts.");
  expect(note("discord.command_used", "same")).toStartWith("Coming from Discord and waiting on Twitch? They need to have connected their accounts.");
  // Nothing to say on one platform, for anyone, or for somebody who is known on both.
  expect(note("discord.command_used", "same", button)).toBeNull();
  expect(note("twitch.raid", "anyone", button)).toBeNull();
  expect(note("discord.account_linked", "same", button)).toBeNull();
  expect(note("discord.account_linked", "same")).toBeNull();
});
