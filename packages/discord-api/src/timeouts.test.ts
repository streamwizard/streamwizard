import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { DiscordApi, editDiscordChannelMessage, executeDiscordWebhook, getDiscordTokenOwner, sendDiscordChannelMessage, sendDiscordDirectMessage } from "./index";

// A Discord that takes a request and never answers it, on this computer.
const silent = Bun.serve({ port: 0, idleTimeout: 0, fetch: () => new Promise<Response>(() => {}) });
const realFetch = globalThis.fetch;
const realTimeout = AbortSignal.timeout.bind(AbortSignal);
const tokenBefore = process.env.DISCORD_BOT_TOKEN;
/** Paths Discord does answer, so the call after them is the one that hangs. */
let answers: Record<string, unknown> = {};

beforeAll(() => {
  process.env.DISCORD_BOT_TOKEN = "bot";
  spyOn(AbortSignal, "timeout").mockImplementation((ms) => realTimeout(ms === 10_000 ? 20 : ms));
  spyOn(globalThis, "fetch").mockImplementation(((input: string, init?: RequestInit) => {
    const { pathname } = new URL(input);
    const answer = answers[pathname];
    return answer ? Promise.resolve(Response.json(answer)) : realFetch(`http://127.0.0.1:${silent.port}${pathname}`, init);
  }) as typeof fetch);
});
afterAll(() => {
  mock.restore();
  silent.stop(true);
  if (tokenBefore === undefined) delete process.env.DISCORD_BOT_TOKEN;
  else process.env.DISCORD_BOT_TOKEN = tokenBefore;
});

const api = new DiscordApi({ botToken: "bot", guildId: "1" });
const message = { content: "hi" };
const calls: [string, () => Promise<unknown>][] = [
  ["give a role", () => api.members.assignRole("2", "3")],
  ["take a role", () => api.members.removeRole("2", "3")],
  ["read a member's roles", () => api.members.getRoleIds("2")],
  ["ban", () => api.members.ban("2")],
  ["lift a ban", () => api.members.unban("2")],
  ["look a ban up", () => api.members.isBanned("2")],
  ["read a member", () => api.guilds.getMember("2")],
  ["make a role", () => api.guilds.createRole({ name: "Live" })],
  ["ask whose token it is", () => getDiscordTokenOwner("token")],
  ["post in a channel", () => sendDiscordChannelMessage("4", message)],
  ["edit a message", () => editDiscordChannelMessage("4", "5", message)],
  ["open a direct message", () => sendDiscordDirectMessage("2", message)],
  ["post to a webhook", () => executeDiscordWebhook({ id: "123456789012345678", token: "t".repeat(68) }, message)],
];

test.each(calls)("%s: ends when Discord doesn't answer", async (_, call) => {
  expect(String(await call().catch((error) => error))).toMatch(/timed out|TimeoutError/);
});

test("a direct message ends when Discord opens the channel and then stops answering", async () => {
  answers = { "/api/v10/users/@me/channels": { id: "9" } };
  expect(String(await sendDiscordDirectMessage("2", message).catch((error) => error))).toContain("timed out");
  answers = {};
});
