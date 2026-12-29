import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { ChatInputCommandInteraction } from "discord.js";

Object.assign(process.env, {
  NODE_ENV: "development",
  SUPABASE_URL: "http://127.0.0.1:9",
  SUPABASE_SECRET_KEY: "test",
  DISCORD_BOT_TOKEN: "test",
  DISCORD_CLIENT_ID: "test",
  NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
});

const count = spyOn(await import("@repo/metrics"), "trackDiscordCommand").mockImplementation(() => {});
spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});
spyOn(await import("@/lib/permissions"), "canRunCommand").mockResolvedValue(true);
const ofStreamer = spyOn(await import("@/modules/chat-commands/answer"), "runSlashCommand");
const { runCommand, runCommandOfStreamer } = await import("./commands");
afterAll(() => mock.restore());
beforeEach(() => void count.mockClear());

const STREAMER = { kind: "streamer" } as unknown as Parameters<typeof runCommand>[1];

function interaction(name: string, execute: () => Promise<void> = async () => {}) {
  return {
    commandName: name,
    isChatInputCommand: () => true,
    inCachedGuild: () => false,
    reply: async () => {},
    client: { commands: new Map([[name, { data: { name, toJSON: () => ({}) }, execute }]]) },
  } as unknown as ChatInputCommandInteraction;
}

test("counts every run of our own commands, in a streamer's server too, and whether it worked", async () => {
  await runCommand(interaction("ping"), STREAMER);
  await runCommand(interaction("ping", () => Promise.reject(new Error("broken"))), STREAMER);
  expect(count.mock.calls).toEqual([
    [{ command: "ping", ok: true, durationMs: expect.any(Number) }],
    [{ command: "ping", ok: false, durationMs: expect.any(Number) }],
  ]);
});

test("the name of a command a streamer made is never written", async () => {
  ofStreamer.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("broken"));
  await runCommandOfStreamer(interaction("their-secret-name"));
  await runCommandOfStreamer(interaction("their-secret-name"));
  expect(count.mock.calls.map(([run]) => [run.command, run.ok])).toEqual([
    ["streamer-command", true],
    ["streamer-command", false],
  ]);
});
