import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createServiceAuth, resetSigningKey, serviceAuthHeader, type ServiceAuthResult, type ServiceJwk } from "@repo/service-token";
import type { BotResult, DiscordBotClientConfig } from "./index";

// A bot on loopback that checks the token the way the real one does. The tests
// say what it answers and look at what it was asked.

mock.module("server-only", () => ({}));
const reported: { tag: string; extra?: Record<string, unknown> }[] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (_error: unknown, tag: string, extra?: Record<string, unknown>) => void reported.push({ tag, extra }),
}));
const { createDiscordBotClient } = await import("./index");

const GUILD = "111111111111111111";
const CHANNEL = "222222222222222222";
const POSTED = "333333333333333333";
const VIEWER = "444444444444444444";
const ROW = "aaaaaaaa-0000-0000-0000-000000000001";

type Client = ReturnType<typeof createDiscordBotClient>;
interface Asked {
  method: string;
  path: string;
  body: unknown;
  auth: ServiceAuthResult;
}

let asked: Asked[] = [];
let answer: () => Response | Promise<Response>;
let bot: ReturnType<typeof Bun.serve>;
let client: Client;

const previousKey = process.env.WS_SERVICE_SIGNING_JWK;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const shared = { kid: "test-key", alg: "EdDSA", svc: "web-admin" };
  process.env.WS_SERVICE_SIGNING_JWK = JSON.stringify({ ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), ...shared });
  resetSigningKey();
  const publicKey = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), ...shared } as ServiceJwk;
  const auth = createServiceAuth({ audience: "discord-bot", jwks: { keys: [publicKey] } });

  bot = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const body = (await req.json()) as { discordUserId?: string };
      const [, , group, guildId] = path.split("/");
      const header = req.headers.get("authorization");
      asked.push({
        method: req.method,
        path,
        body,
        auth:
          group === "servers"
            ? await auth.authorize(header, "discord-servers", guildId)
            : group === "viewers"
              ? await auth.authorize(header, "discord-viewers", body.discordUserId)
              : await auth.authorize(header, "discord-guilds"),
      });
      return answer();
    },
  });
});

const clientWith = (config: Partial<DiscordBotClientConfig>) =>
  createDiscordBotClient({ baseUrl: bot.url.href, authorization: serviceAuthHeader, ...config });

beforeEach(() => {
  asked = [];
  reported.length = 0;
  answer = () => Response.json({ ok: true });
  client = clientWith({});
});
afterEach(() => {
  mock.restore();
});
afterAll(async () => {
  await bot.stop(true);
  if (previousKey === undefined) delete process.env.WS_SERVICE_SIGNING_JWK;
  else process.env.WS_SERVICE_SIGNING_JWK = previousKey;
  resetSigningKey();
});

const done = { ok: true };
const postedIn = { ok: true, channelId: CHANNEL, messageIds: [POSTED] };

const SERVER_CALLS: [string, (c: Client) => Promise<BotResult<unknown>>, string, unknown, unknown][] = [
  ["refresh", (c) => c.refreshServer(GUILD), "/refresh", {}, done],
  ["refresh after a switch", (c) => c.refreshServer(GUILD, { switchedOn: ["invites"] }), "/refresh", { switchedOn: ["invites"] }, done],
  ["leave", (c) => c.leaveServer(GUILD), "/leave", {}, done],
  ["publish a message", (c) => c.publishMessage(GUILD, ROW, { channelId: CHANNEL }), `/messages/${ROW}/publish`, { channelId: CHANNEL }, postedIn],
  ["take a message out of Discord", (c) => c.takeDownMessage(GUILD, ROW), `/messages/${ROW}/take-down`, {}, done],
  ["delete a message", (c) => c.deleteMessage(GUILD, ROW), `/messages/${ROW}/delete`, {}, done],
  [
    "place the link message",
    (c) => c.placeLinkPanel(GUILD, { channelId: CHANNEL }),
    "/link-panel",
    { channelId: CHANNEL },
    { ok: true, channelId: CHANNEL, messageId: POSTED },
  ],
  [
    "take the link message away",
    (c) => c.placeLinkPanel(GUILD, { channelId: null }),
    "/link-panel",
    { channelId: null },
    { ok: true, channelId: null, messageId: null },
  ],
  ["read names", (c) => c.readMemberNames(GUILD, [CHANNEL]), "/member-names", { userIds: [CHANNEL] }, { members: [{ id: CHANNEL, name: "Mia", avatarUrl: "https://cdn.discordapp.com/a.webp" }] }],
  ["test the birthday message", (c) => c.testBirthday(GUILD), "/birthday-test", {}, { ok: true, channelId: CHANNEL }],
  ["test the welcome", (c) => c.testWelcome(GUILD), "/welcome-test", {}, { ok: true, channelId: CHANNEL }],
  ["test the leave message", (c) => c.testLeave(GUILD), "/leave-test", {}, { ok: true, channelId: CHANNEL }],
  ["test the boost message", (c) => c.testBoost(GUILD), "/boost-test", {}, { ok: true, channelId: CHANNEL }],
  [
    "publish a ticket panel",
    (c) => c.publishTicketPanel(GUILD, ROW, { channelId: CHANNEL }),
    `/ticket-panels/${ROW}/publish`,
    { channelId: CHANNEL },
    postedIn,
  ],
  ["remove a ticket panel", (c) => c.removeTicketPanel(GUILD, ROW), `/ticket-panels/${ROW}/remove`, {}, done],
];

describe("a streamer's server", () => {
  test.each(SERVER_CALLS)("%s: the right path and body, with a token for that server", async (_, call, path, body, said) => {
    answer = () => Response.json(said);
    expect(await call(client)).toEqual({ ok: true, data: said });
    expect(asked).toEqual([
      {
        method: "POST",
        path: `/internal/servers/${GUILD}${path}`,
        body,
        auth: { ok: true, service: "web-admin", claims: { guild: GUILD } },
      },
    ]);
    expect(reported).toEqual([]);
  });

  test("a refusal comes back with its reason and its sentence", async () => {
    answer = () => Response.json({ error: "The bot can't post in #news.", code: "channel" }, { status: 409 });
    expect(await client.publishMessage(GUILD, ROW, { channelId: CHANNEL })).toEqual({
      ok: false,
      reason: "refused",
      code: "channel",
      error: "The bot can't post in #news.",
    });
    expect(reported).toEqual([]);
  });

  test("a reason this app doesn't know yet still shows its sentence", async () => {
    answer = () => Response.json({ error: "Discord is updating.", code: "discord_updating" }, { status: 409 });
    expect(await client.leaveServer(GUILD)).toMatchObject({ reason: "refused", code: "other", error: "Discord is updating." });
  });

  // An answer that wasn't written for a user is never shown to one.
  test.each<[string, () => Response, RegExp]>([
    ["a token it doesn't take", () => Response.json({ error: "Unauthorized" }, { status: 401 }), /reach the bot/],
    ["a body it doesn't take", () => Response.json({ error: "Invalid body" }, { status: 400 }), /reach the bot/],
    ["a bot without this route", () => new Response("404 Not Found", { status: 404 }), /reach the bot/],
    ["a crash", () => Response.json({ error: "Internal error" }, { status: 500 }), /didn't confirm/],
    ["an answer without what it posted", () => Response.json({ ok: true }), /didn't confirm/],
    ["something that isn't JSON", () => new Response("<html>"), /didn't confirm/],
  ])("%s is reported and counts as no answer", async (_, reply, words) => {
    answer = reply;
    const result = await client.publishMessage(GUILD, ROW, { channelId: CHANNEL });
    expect(result).toEqual({ ok: false, reason: "unreachable", error: expect.stringMatching(words) });
    expect(reported).toEqual([{ tag: "discord.bot-call.answer", extra: { path: "/messages/:id/publish", guildId: GUILD } }]);
  });

  test("a bot that isn't connected to Discord yet is no answer, and no incident", async () => {
    answer = () => Response.json({ error: "Bot is not connected to Discord yet" }, { status: 503 });
    expect(await client.leaveServer(GUILD)).toMatchObject({ reason: "unreachable" });
    expect(reported).toEqual([]);
  });

  test("a bot that takes too long: the call ends, and the text doesn't say that nothing happened", async () => {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const limits: number[] = [];
    spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      limits.push(ms);
      return realTimeout(20);
    });
    answer = () => new Promise<Response>(() => {});
    expect(await client.publishMessage(GUILD, ROW, { channelId: CHANNEL })).toEqual({
      ok: false,
      reason: "unreachable",
      error: expect.stringMatching(/didn't confirm/),
    });
    expect(limits).toEqual([60_000]);
    expect(reported).toHaveLength(1);
  });

  test("a bot that stops in the middle of it: the text doesn't say that nothing happened either", async () => {
    const stopping = Bun.serve({
      port: 0,
      async fetch(_req, server): Promise<Response> {
        await server.stop(true);
        return new Response();
      },
    });
    expect(await clientWith({ baseUrl: stopping.url.href }).publishMessage(GUILD, ROW, { channelId: CHANNEL })).toEqual({
      ok: false,
      reason: "unreachable",
      error: expect.stringMatching(/didn't confirm/),
    });
  });
});

describe("a viewer who linked", () => {
  test("goes out with a token for that viewer, and their id isn't reported when it fails", async () => {
    expect(await client.viewerLinked(VIEWER)).toEqual({ ok: true, data: { ok: true } });
    expect(asked).toEqual([
      {
        method: "POST",
        path: "/internal/viewers/linked",
        body: { discordUserId: VIEWER },
        auth: { ok: true, service: "web-admin", claims: { viewer: VIEWER } },
      },
    ]);

    answer = () => new Response("no", { status: 500 });
    await client.viewerLinked(VIEWER);
    expect(reported).toHaveLength(1);
    expect(JSON.stringify(reported)).not.toContain(VIEWER);
  });
});

describe("the staff routes of our own server", () => {
  test("take any path and body, and give the answer as it is", async () => {
    answer = () => Response.json({ ok: true, messageId: "9" });
    expect(await client.callGuild<{ messageId: string }>(GUILD, "/ticket-panel", { channelId: null })).toEqual({
      ok: true,
      data: { ok: true, messageId: "9" } as never,
    });
    expect(asked[0]).toEqual({
      method: "POST",
      path: `/internal/guilds/${GUILD}/ticket-panel`,
      body: { channelId: null },
      auth: { ok: true, service: "web-admin", claims: {} },
    });
  });

  test("the bot's own sentence comes back, or its status when it has none", async () => {
    answer = () => Response.json({ error: "Already claimed by Sam" }, { status: 409 });
    expect(await client.callGuild(GUILD, "/x")).toMatchObject({ ok: false, reason: "refused", error: "Already claimed by Sam" });
    for (const body of ["nope", "null"]) {
      answer = () => new Response(body, { status: 502 });
      expect(await client.callGuild(GUILD, "/x")).toMatchObject({ ok: false, reason: "refused", error: "Bot returned 502" });
    }
  });

  test("waits 5 seconds, or as long as the caller says", async () => {
    const timeout = spyOn(AbortSignal, "timeout");
    await client.callGuild(GUILD, "/x");
    await client.callGuild(GUILD, "/x", {}, { timeoutMs: 60_000 });
    expect(timeout.mock.calls).toEqual([[5_000], [60_000]]);
  });
});

describe("without a bot to call", () => {
  test("no address or no key: nothing is sent, and a missing address is reported once", async () => {
    for (const off of [clientWith({ baseUrl: undefined }), clientWith({ authorization: async () => null })]) {
      expect(await off.leaveServer(GUILD)).toMatchObject({ ok: false, reason: "unreachable" });
      expect(await off.callGuild(GUILD, "/x")).toEqual({
        ok: false,
        reason: "unreachable",
        error: "The bot's internal API isn't configured",
      });
    }
    expect(asked).toEqual([]);
    expect(reported).toEqual([{ tag: "discord.bot-call.no-address", extra: undefined }]);
  });

  test("a key that can't sign is reported, and nothing is sent", async () => {
    const broken = clientWith({ authorization: () => Promise.reject(new Error("bad key")) });
    expect(await broken.callGuild(GUILD, "/x")).toMatchObject({ reason: "unreachable", error: "Couldn't authorize the call to the bot" });
    expect(reported.map((report) => report.tag)).toEqual(["discord.bot-call.sign"]);
    expect(asked).toEqual([]);
  });

  test("a bot that is down is reported", async () => {
    const down = Bun.serve({ port: 0, fetch: () => new Response() });
    const baseUrl = down.url.href;
    await down.stop(true);
    const lost = clientWith({ baseUrl });
    expect(await lost.callGuild(GUILD, "/x")).toMatchObject({ reason: "unreachable", error: "Couldn't reach the bot" });
    expect(await lost.leaveServer(GUILD)).toMatchObject({ reason: "unreachable", error: expect.stringMatching(/reach the bot/) });
    expect(reported.map((report) => report.tag)).toEqual(["discord.bot-call", "discord.bot-call"]);
  });
});
