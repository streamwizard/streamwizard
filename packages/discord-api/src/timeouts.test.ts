import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import {
  createDiscordForumPost,
  createDiscordInvite,
  createDiscordThread,
  deleteDiscordChannelMessage,
  DiscordApi,
  editDiscordChannelMessage,
  executeDiscordWebhook,
  getDiscordChannel,
  getDiscordChannelMemberPermissions,
  getDiscordTokenOwner,
  renameDiscordChannel,
  sendDiscordChannelMessage,
  sendDiscordDirectMessage,
} from "./index";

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
  ["read a member's permissions", () => api.members.getPermissions("2")],
  ["make a role", () => api.guilds.createRole({ name: "Live" })],
  ["make a channel", () => api.guilds.createChannel({ name: "Members: 1", type: 2 })],
  ["leave a server", () => api.guilds.leave()],
  ["read the events", () => api.events.list()],
  ["change an event", () => api.events.edit("6", { name: "Stream" })],
  ["delete an event", () => api.events.delete("6")],
  ["read the invites", () => api.invites.list()],
  ["read a server's own address", () => api.invites.getVanity()],
  ["ask whose token it is", () => getDiscordTokenOwner("token")],
  ["post in a channel", () => sendDiscordChannelMessage("4", message)],
  ["edit a message", () => editDiscordChannelMessage("4", "5", message)],
  ["delete a message", () => deleteDiscordChannelMessage("4", "5")],
  ["read a channel", () => getDiscordChannel("4")],
  ["rename a channel", () => renameDiscordChannel("4", "Members: 1")],
  ["read permissions in a channel", () => getDiscordChannelMemberPermissions("4", "2")],
  ["make an invite", () => createDiscordInvite("4", { max_age: 0, max_uses: 0 })],
  ["start a thread", () => createDiscordThread("4", { name: "Tonight" })],
  ["start a forum post", () => createDiscordForumPost("4", { name: "Tonight", message })],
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
