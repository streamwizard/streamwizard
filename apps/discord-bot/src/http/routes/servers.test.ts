import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { createServiceAuth, resetSigningKey, signServiceToken, type ServiceJwk } from "@repo/service-token";
import * as bot from "@/test/fake-bot";
import { fillServer, linkServer } from "@/test/fill-server";
import { outage, rowsOf } from "@/test/fake-database";

// Who may ask the bot what, over its internal API: our own server for staff,
// one streamer's server at a time, and one viewer at a time.

const client = await bot.startBot();
const { createInternalApp } = await import("../app");
const { forgetServer } = await import("@/modules/servers/sync-server");
const { ticketsFeature } = await import("@/lib/tickets/feature");
const { voiceFeature } = await import("@/lib/voice/feature");
const { getTicketConfig } = await import("@/lib/tickets/config");

const { MEMBER_ID, OTHER_ID, OWN_SERVER } = bot;
const STREAMER = "90000000000000002";
const OTHER_STREAMER = "90000000000000003";
const NOBODY = "90000000000000004";
const LEGACY_SECRET = "the-old-secret-of-web-admin";
const previousKey = process.env.WS_SERVICE_SIGNING_JWK;
let publicKey: ServiceJwk;

const starts = spyOn(voiceFeature, "start");

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const jwk = await exportJWK(pair.publicKey);
  const kid = await calculateJwkThumbprint(jwk);
  publicKey = { ...jwk, kid, alg: "EdDSA", svc: "web-admin" };
  process.env.WS_SERVICE_SIGNING_JWK = JSON.stringify({ ...(await exportJWK(pair.privateKey)), kid, alg: "EdDSA", svc: "web-admin" });
  resetSigningKey();
});
afterAll(() => {
  if (previousKey === undefined) delete process.env.WS_SERVICE_SIGNING_JWK;
  else process.env.WS_SERVICE_SIGNING_JWK = previousKey;
  resetSigningKey();
});

beforeEach(() => {
  bot.resetBot();
  starts.mockReset();
  starts.mockResolvedValue(undefined);
  delete ticketsFeature.viewerLinked;
  for (const id of [OWN_SERVER, STREAMER, OTHER_STREAMER]) {
    forgetServer(id);
    bot.inServer(id);
    fillServer(id);
  }
  linkServer(STREAMER);
  linkServer(OTHER_STREAMER);
  bot.inServer(NOBODY);
});

const app = () => createInternalApp(client, { auth: createServiceAuth({ audience: "discord-bot", jwks: { keys: [publicKey] } }), legacySecret: LEGACY_SECRET });

async function post(path: string, token: string, body: unknown = {}): Promise<{ status: number; body: unknown }> {
  const res = await app().request(path, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const forServer = (guild: string) => signServiceToken("discord-servers", { guild });
const forViewer = (viewer: string) => signServiceToken("discord-viewers", { viewer });
const refresh = (guild: string) => `/internal/servers/${guild}/refresh`;
const UNAUTHORIZED = { status: 401, body: { error: "Unauthorized" } };

describe("a streamer's server", () => {
  test("a token for that server gets in", async () => {
    expect(await post(refresh(STREAMER), await forServer(STREAMER))).toEqual({ status: 200, body: { ok: true } });
  });

  test("a token for another server doesn't", async () => {
    expect(await post(refresh(STREAMER), await forServer(OTHER_STREAMER))).toEqual(UNAUTHORIZED);
  });

  test("nor does staff's token for our own server, the old secret, or a viewer's token", async () => {
    expect(await post(refresh(STREAMER), await signServiceToken("discord-guilds"))).toEqual(UNAUTHORIZED);
    expect(await post(refresh(STREAMER), LEGACY_SECRET)).toEqual(UNAUTHORIZED);
    expect(await post(refresh(STREAMER), await forViewer(STREAMER))).toEqual(UNAUTHORIZED);
  });

  test("our own server isn't one, whatever is saved about it", async () => {
    linkServer(OWN_SERVER);
    const answer = await post(`/internal/servers/${OWN_SERVER}/leave`, await forServer(OWN_SERVER));
    expect(answer).toMatchObject({ status: 404, body: { code: "not_in_server" } });
    expect(bot.sent).toEqual([]);
  });

  test("a server nobody added isn't one, with a sentence for the user", async () => {
    const answer = await post(refresh(NOBODY), await forServer(NOBODY));
    expect(answer).toEqual({ status: 404, body: { code: "not_in_server", error: "The bot isn't in this server. Add it again, then try once more." } });
  });

  test("a body that isn't right is refused", async () => {
    expect((await post(refresh(STREAMER), await forServer(STREAMER), { switchedOn: "voice" })).status).toBe(400);
  });

  test("isn't there at all without service keys", async () => {
    const bare = createInternalApp(client, { auth: createServiceAuth({ audience: "discord-bot" }), legacySecret: LEGACY_SECRET });
    const answers = await Promise.all(
      [refresh(STREAMER), "/internal/viewers/linked"].map((path) => bare.request(path, { method: "POST", headers: { authorization: `Bearer ${LEGACY_SECRET}` } })),
    );
    expect(answers.map(({ status }) => status)).toEqual([404, 404]);
  });

  test("a database that doesn't answer is a crash, not a refusal", async () => {
    outage.of = (name) => name === "discord_servers";
    const res = await app().request(refresh(STREAMER), { method: "POST", headers: { authorization: `Bearer ${await forServer(STREAMER)}` }, body: "{}" });
    expect(res.status).toBe(500);
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot internal-http"]);
  });
});

describe("our own server", () => {
  const cache = (guild: string) => `/internal/guilds/${guild}/cache/tickets`;

  test("staff's token and the old secret get in", async () => {
    expect((await post(cache(OWN_SERVER), await signServiceToken("discord-guilds"))).status).toBe(200);
    expect((await post(cache(OWN_SERVER), LEGACY_SECRET)).status).toBe(200);
  });

  test("a streamer's server isn't reached that way", async () => {
    expect((await post(cache(STREAMER), await signServiceToken("discord-guilds"))).status).toBe(404);
    expect((await post(cache(STREAMER), LEGACY_SECRET)).status).toBe(404);
  });
});

describe("refresh", () => {
  test("what the bot remembered is read again", async () => {
    await getTicketConfig(STREAMER);
    const settings = rowsOf("discord_ticket_settings").find((row) => row.guild_id === STREAMER)!;
    settings.close_mode = "either";
    expect((await getTicketConfig(STREAMER)).settings?.close_mode).toBe("staff_only");
    await post(refresh(STREAMER), await forServer(STREAMER));
    expect((await getTicketConfig(STREAMER)).settings?.close_mode).toBe("either");
  });

  test("the first pass runs for what just went on, not for a save of something else", async () => {
    const save = async (switchedOn: string[]) => {
      await post(refresh(STREAMER), await forServer(STREAMER), { switchedOn });
      await bot.settle();
      const calls = starts.mock.calls.length;
      starts.mockClear();
      return calls;
    };
    expect(await save([])).toBe(1); // The first time the bot hears of the server.
    expect(await save(["welcome", "something_new"])).toBe(0);
    expect(await save(["voice"])).toBe(1);
  });

  test("nothing starts for a switch that is off again, or without a plan", async () => {
    rowsOf("discord_server_settings").find((row) => row.guild_id === STREAMER)!.voice_enabled = false;
    await post(refresh(STREAMER), await forServer(STREAMER), { switchedOn: ["voice"] });
    rowsOf("discord_servers").find((row) => row.guild_id === OTHER_STREAMER)!.has_plan = false;
    await post(refresh(OTHER_STREAMER), await forServer(OTHER_STREAMER), { switchedOn: ["voice"] });
    await bot.settle();
    expect(starts).not.toHaveBeenCalled();
  });
});

describe("leave", () => {
  const leave = async (guild: string) => post(`/internal/servers/${guild}/leave`, await forServer(guild));

  test("the bot leaves, and it is saved", async () => {
    expect(await leave(STREAMER)).toEqual({ status: 200, body: { ok: true } });
    expect(bot.servers.has(STREAMER)).toBe(false);
    expect(rowsOf("discord_servers").find((row) => row.guild_id === STREAMER)!.removed_at).toBeString();
  });

  test("a server it was already out of is fine", async () => {
    bot.servers.delete(STREAMER);
    client.guilds.cache.delete(STREAMER);
    expect((await leave(STREAMER)).status).toBe(200);
  });

  test("Discord doesn't let it: nothing is saved as removed", async () => {
    bot.discordAnswers.with = (method, path) => (method === "DELETE" && path.startsWith("/users/@me/guilds") ? Response.json({ message: "no", code: 0 }, { status: 500 }) : null);
    const res = await app().request(`/internal/servers/${STREAMER}/leave`, { method: "POST", headers: { authorization: `Bearer ${await forServer(STREAMER)}` }, body: "{}" });
    expect(res.status).toBe(500);
    expect(rowsOf("discord_servers").find((row) => row.guild_id === STREAMER)!.removed_at).toBeNull();
  });
});

describe("a viewer who linked their account", () => {
  const linked = "/internal/viewers/linked";

  test("every feature that wants to know hears it, for that viewer", async () => {
    const heard: string[] = [];
    ticketsFeature.viewerLinked = async (id) => void heard.push(id);
    expect(await post(linked, await forViewer(MEMBER_ID), { discordUserId: MEMBER_ID })).toEqual({ status: 200, body: { ok: true } });
    expect(heard).toEqual([MEMBER_ID]);
  });

  test("a token for somebody else, for a server or the old secret doesn't get in", async () => {
    let heard = 0;
    ticketsFeature.viewerLinked = async () => void heard++;
    const body = { discordUserId: MEMBER_ID };
    expect(await post(linked, await forViewer(OTHER_ID), body)).toEqual(UNAUTHORIZED);
    expect(await post(linked, await forServer(MEMBER_ID), body)).toEqual(UNAUTHORIZED);
    expect(await post(linked, LEGACY_SECRET, body)).toEqual(UNAUTHORIZED);
    expect(await post(linked, await forViewer(MEMBER_ID), {})).toEqual(UNAUTHORIZED);
    expect(heard).toBe(0);
  });

  test("a feature that fails is reported, and the answer stays", async () => {
    ticketsFeature.viewerLinked = async () => {
      throw new Error("no answer");
    };
    expect((await post(linked, await forViewer(MEMBER_ID), { discordUserId: MEMBER_ID })).status).toBe(200);
    await bot.settle();
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot viewers: linked"]);
  });
});
