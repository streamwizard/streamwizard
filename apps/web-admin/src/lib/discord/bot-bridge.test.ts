import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { createServiceAuth, resetSigningKey, type ServiceJwk } from "@repo/service-token";

const SECRET = "o".repeat(40);
const GUILD = "111111111111111111";
const VIEWER = "444444444444444444";

const sent: { path: string; header: string }[] = [];
const bot = Bun.serve({
  port: 0,
  fetch(req) {
    sent.push({ path: new URL(req.url).pathname, header: req.headers.get("authorization") ?? "" });
    return Response.json({ ok: true });
  },
});

const previousKey = process.env.WS_SERVICE_SIGNING_JWK;
let publicKey: ServiceJwk;

const env = { DISCORD_BOT_INTERNAL_URL: bot.url.href, DISCORD_BOT_INTERNAL_SECRET: SECRET as string | undefined, WS_SERVICE_SIGNING_JWK: "set" };
mock.module("@/lib/env", () => ({ env }));
const { callBot, discordBot, staleWarning } = await import("./bot-bridge");

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const shared = { kid: "test-web-admin", alg: "EdDSA", svc: "web-admin" };
  process.env.WS_SERVICE_SIGNING_JWK = JSON.stringify({ ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), ...shared });
  publicKey = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), ...shared } as ServiceJwk;
  resetSigningKey();
});

beforeEach(() => {
  sent.length = 0;
});

afterAll(async () => {
  await bot.stop(true);
  if (previousKey === undefined) delete process.env.WS_SERVICE_SIGNING_JWK;
  else process.env.WS_SERVICE_SIGNING_JWK = previousKey;
  resetSigningKey();
});

test("the old secret only goes to the routes of our own server", async () => {
  expect(await callBot(GUILD, "/settings/refresh")).toEqual({ ok: true, data: { ok: true } });
  expect((await discordBot.refreshServer(GUILD)).ok).toBe(true);
  expect((await discordBot.viewerLinked(VIEWER)).ok).toBe(true);

  expect(sent.map((one) => one.path)).toEqual([
    `/internal/guilds/${GUILD}/settings/refresh`,
    `/internal/servers/${GUILD}/refresh`,
    "/internal/viewers/linked",
  ]);
  const [own, server, viewer] = sent.map((one) => one.header);
  expect(own).toBe(`Bearer ${SECRET}`);

  const auth = createServiceAuth({ audience: "discord-bot", jwks: { keys: [publicKey] } });
  expect((await auth.authorize(server, "discord-servers", GUILD)).ok).toBe(true);
  expect((await auth.authorize(viewer, "discord-viewers", VIEWER)).ok).toBe(true);
});

test("without the old secret our own server gets a token too", async () => {
  env.DISCORD_BOT_INTERNAL_SECRET = undefined;
  await callBot(GUILD, "/settings/refresh");
  env.DISCORD_BOT_INTERNAL_SECRET = SECRET;
  const auth = createServiceAuth({ audience: "discord-bot", jwks: { keys: [publicKey] } });
  expect(await auth.authorize(sent[0]!.header, "discord-guilds")).toEqual({ ok: true, service: "web-admin", claims: {} });
});

test("a save the bot didn't hear about gets a warning with the reason", () => {
  expect(staleWarning({ ok: true, data: {} })).toBeNull();
  expect(staleWarning({ ok: false, reason: "unreachable", error: "Couldn't reach the bot" })).toBe(
    "Saved, but the bot didn't confirm (Couldn't reach the bot). The change applies within a few minutes.",
  );
});
