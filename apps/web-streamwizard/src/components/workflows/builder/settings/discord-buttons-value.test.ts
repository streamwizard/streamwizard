import { expect, test } from "bun:test";
import { DiscordButtonsSchema } from "@repo/workflows/catalog/discord-fields";
import { newButton, readButtons } from "./discord-buttons-value";

test("a new button gets an id no other one has, also after one in the middle is removed", () => {
  const first = newButton([]);
  const second = newButton([first]);
  const third = newButton([second]);
  expect(new Set([first.id, second.id]).size).toBe(2);
  expect(third.id).not.toBe(second.id);
});

test("half filled in buttons can be edited, and keep their own ids", () => {
  const buttons = readButtons([{ id: "yes", label: "Yes", name: "yes", style: "success" }, { id: "yes", style: "pink" }, null, "x"]);
  expect(buttons[0]).toEqual({ id: "yes", label: "Yes", name: "yes", style: "success" });
  expect(buttons).toHaveLength(2);
  expect(buttons[1]).toMatchObject({ label: "", name: "", style: "secondary" });
  expect(buttons[1]?.id).not.toBe("yes");
});

test("a filled in button passes the check of the save", () => {
  const button = { ...newButton([]), label: "Vote", name: "vote" };
  expect(DiscordButtonsSchema.safeParse([button]).success).toBe(true);
});
