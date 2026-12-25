import { expect, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { testNeedsChannel } from "./try-it-channel";

const START = { from: "trigger", kind: "next" } as const;
const post = (trigger: string, config: Record<string, unknown>) => insertStep(definitionWithTrigger(trigger), START, "discord.send_message", config).definition;

test("a test asks for a channel only when a step uses the one of the command or button", () => {
  expect(testNeedsChannel(post("discord.command_used", { channelId: "{{ event.channel.id }}", text: "Hi" }))).toBe(true);
  expect(testNeedsChannel(post("discord.button_clicked", { channelId: "100000000000000101", text: "In {{ event.channel.name }}" }))).toBe(true);
  expect(testNeedsChannel(post("discord.command_used", { channelId: "100000000000000101", text: "Hi {{ event.member.name }}" }))).toBe(false);
  expect(testNeedsChannel(definitionWithTrigger("twitch.raid"))).toBe(false);
});
