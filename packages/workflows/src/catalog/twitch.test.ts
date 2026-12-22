import { describe, expect, test } from "bun:test";
import { definitionWithTrigger } from "../definition/edit";
import { validateDefinition } from "../definition/validate";
import { twitchChatMessage } from "./twitch";

const issues = (command: string) => validateDefinition(definitionWithTrigger("twitch.chat_message", { command }), { maxSteps: 20 }).issues;

describe("the chat trigger's command", () => {
  test("a cleared box is every message, like a box that was never filled in", () => {
    expect(issues("")).toEqual([]);
    const cleared = twitchChatMessage.config.parse({ command: "" });
    expect(twitchChatMessage.summary(cleared)).toBe("When someone chats");
    expect(twitchChatMessage.whenText?.(cleared)).toBeUndefined();
  });

  test("anything else must be ! and a word", () => {
    expect(issues("!hype")).toEqual([]);
    for (const command of ["hype", "!", "! hype", "!hype train", " "]) expect(issues(command)).toHaveLength(1);
  });
});
