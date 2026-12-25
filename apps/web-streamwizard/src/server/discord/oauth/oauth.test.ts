import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as sentry from "@repo/sentry";
import { env } from "@/lib/env";
import { fakeCookieJar } from "../../../../test/cookie-jar";
import { fakeDiscord } from "../../../../test/fake-discord";

// A visit to Discord and back, with a browser's cookies and a Discord that are
// both ours.

const CLIENT = { DISCORD_CLIENT_ID: "500000000000000001", DISCORD_CLIENT_SECRET: "client-secret" };
Object.assign(env, { NEXT_PUBLIC_BASE_URL: "https://streamwizard.test", ...CLIENT });

const COOKIE = "__Host-discord-install";
const CALLBACK = "https://streamwizard.test/auth/callback/discord/install";
const TOKEN = "SECRET-access-token";
const ME = "500000000000000011";
const GUILD = { id: "500000000000000021", name: "My server", icon: "a_icon" };

const browser = await fakeCookieJar();
const discord = fakeDiscord();
const report = spyOn(sentry, "reportError");
const { startDiscordVisit, finishDiscordVisit } = await import("./visit");
const { DiscordOAuthError, withDiscordToken } = await import("./token");

beforeEach(() => {
  browser.clear();
  report.mockReset().mockReturnValue(undefined);
  discord.answer({
    "POST /oauth2/token": () => Response.json({ access_token: TOKEN, token_type: "Bearer", scope: "identify", guild: GUILD }),
    "POST /oauth2/token/revoke": () => Response.json({}),
    "GET /users/@me": () => Response.json({ id: ME, username: "streamer" }),
  });
});
afterEach(() => setSystemTime());
afterAll(() => {
  browser.restore();
  discord.restore();
  report.mockRestore();
});

const start = async (userId: string | null = "user-1") => new URL(await startDiscordVisit("install", { userId, params: { permissions: "8", scope: "guilds" } }));
const back = (query: Record<string, string>, userId: string | null = "user-1") =>
  finishDiscordVisit("install", new URLSearchParams(query), { userId });
const yes = (address: URL) => ({ state: address.searchParams.get("state")!, iss: "https://discord.com", code: "the-code" });

describe("a visit to Discord", () => {
  test("asks for what the purpose needs, with a state and a challenge that are new every time", async () => {
    const address = await start();
    expect(address.origin + address.pathname).toBe("https://discord.com/oauth2/authorize");
    const { state, code_challenge, ...rest } = Object.fromEntries(address.searchParams);
    expect(rest).toEqual({
      client_id: CLIENT.DISCORD_CLIENT_ID,
      response_type: "code",
      redirect_uri: CALLBACK,
      scope: "bot applications.commands identify",
      code_challenge_method: "S256",
      permissions: "8",
    });
    expect(state!.length).toBeGreaterThanOrEqual(43);
    const again = await start();
    expect(again.searchParams.get("state")).not.toBe(state!);
    expect(again.searchParams.get("code_challenge")).not.toBe(code_challenge!);
  });

  test("keeps its secret in a cookie that scripts, other sites and plain http don't get, for ten minutes", async () => {
    const address = await start();
    const [cookie] = browser.written;
    expect(cookie).toMatchObject({ name: COOKIE, options: { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 600 } });
    expect(cookie!.options).not.toHaveProperty("domain");
    // The address has the challenge, never what it was made from.
    const { verifier } = JSON.parse(cookie!.value) as { verifier: string };
    expect(address.toString()).not.toContain(verifier);
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(address.searchParams.get("code_challenge")!);
  });

  test("gives the code once, with what the exchange needs", async () => {
    const answer = yes(await start());
    const { verifier } = JSON.parse(browser.values.get(COOKIE)!) as { verifier: string };
    expect(await back(answer)).toEqual({ ok: true, grant: { code: "the-code", verifier, redirectUri: CALLBACK } });
    // Deleted the way a browser accepts for this kind of cookie.
    expect(browser.written.at(-1)).toMatchObject({ name: COOKIE, value: "", options: { secure: true, path: "/", maxAge: 0 } });
    expect(await back(answer)).toEqual({ ok: false, reason: "expired" });
  });

  test("a state that isn't the one of this browser is refused, and the real visit can still finish", async () => {
    const address = await start();
    for (const state of ["", "x", `${yes(address).state}x`]) {
      expect(await back({ ...yes(address), state })).toEqual({ ok: false, reason: "expired" });
    }
    expect(await back(yes(address))).toMatchObject({ ok: true });
  });

  test.each([
    ["another account is signed in", { userId: "user-2" }],
    ["nobody is signed in", { userId: null }],
    ["it was for something else", { change: { purpose: "link" } }],
    ["it was for another address", { change: { redirectUri: "https://elsewhere.test/auth/callback/discord/install" } }],
    ["the cookie is not one of ours", { raw: "{not json" }],
    ["the cookie misses a part", { change: { verifier: "" } }],
  ])("is refused and over when %s", async (_, { userId = "user-1", change, raw }: { userId?: string | null; change?: object; raw?: string }) => {
    const address = await start();
    browser.values.set(COOKIE, raw ?? JSON.stringify({ ...(JSON.parse(browser.values.get(COOKIE)!) as object), ...change }));
    expect(await back(yes(address), userId)).toEqual({ ok: false, reason: "expired" });
    expect(await back(yes(address), "user-2")).toEqual({ ok: false, reason: "expired" });
  });

  test("a viewer is asked for no more than linking needs, and that visit doesn't answer another purpose", async () => {
    const address = new URL(await startDiscordVisit("link", { userId: null }));
    expect(address.searchParams.get("scope")).toBe("identify connections");
    expect(address.searchParams.get("redirect_uri")).toBe("https://streamwizard.test/auth/callback/discord/viewer-link");
    const query = new URLSearchParams(yes(address));
    for (const purpose of ["unlink", "install"] as const) {
      expect(await finishDiscordVisit(purpose, query, { userId: null })).toEqual({ ok: false, reason: "expired" });
    }
    expect(await finishDiscordVisit("link", query, { userId: null })).toMatchObject({ ok: true });
  });

  test("is over after ten minutes, also when the browser kept the cookie", async () => {
    const address = await start();
    setSystemTime(new Date(Date.now() + 10 * 60_000 + 1));
    expect(await back(yes(address))).toEqual({ ok: false, reason: "expired" });
  });

  test.each([undefined, "", "https://discord.com.evil.test", "http://discord.com"])("refuses an answer that says it is from %p", async (iss) => {
    const { state, code } = yes(await start());
    expect(await back({ state, code, ...(iss !== undefined && { iss }) })).toEqual({ ok: false, reason: "refused" });
    expect(report).toHaveBeenCalledTimes(1);
  });

  test("tells a no apart from an error, and reports only the error", async () => {
    const no = yes(await start());
    expect(await back({ state: no.state, iss: no.iss, error: "access_denied" })).toEqual({ ok: false, reason: "cancelled" });
    expect(report).not.toHaveBeenCalled();
    const wrong = yes(await start());
    expect(await back({ ...wrong, error: "invalid_scope" })).toEqual({ ok: false, reason: "refused" });
    const empty = yes(await start());
    expect(await back({ state: empty.state, iss: empty.iss })).toEqual({ ok: false, reason: "refused" });
    expect(report).toHaveBeenCalledTimes(2);
  });
});

describe("a Discord token", () => {
  const grant = { code: "the-code", verifier: "the-verifier", redirectUri: CALLBACK };
  /** Everything that was reported, as text. */
  const reported = () => report.mock.calls.map((args) => args.map((arg) => (arg instanceof Error ? `${arg.stack} ${String(arg.cause)}` : JSON.stringify(arg))).join(" ")).join("\n");

  test("is exchanged with the verifier, used for one job, and revoked", async () => {
    const seen = await withDiscordToken(grant, async ({ guild, me }) => {
      expect(discord.asked()).not.toContain("POST /oauth2/token/revoke");
      return { guild, me: await me() };
    });
    expect(seen).toEqual({ guild: { id: GUILD.id, name: GUILD.name, iconHash: GUILD.icon }, me: { id: ME } });
    expect(discord.asked()).toEqual(["POST /oauth2/token", "GET /users/@me", "POST /oauth2/token/revoke"]);
    const [exchange, , revoke] = discord.calls;
    const basic = `Basic ${btoa(`${CLIENT.DISCORD_CLIENT_ID}:${CLIENT.DISCORD_CLIENT_SECRET}`)}`;
    expect(Object.fromEntries(exchange!.form)).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: CALLBACK,
      code_verifier: "the-verifier",
    });
    expect(exchange!.authorization).toBe(basic);
    expect(Object.fromEntries(revoke!.form)).toEqual({ token: TOKEN, token_type_hint: "access_token" });
  });

  test("is revoked when the job fails, and the job's own error comes through", async () => {
    const own = new Error("the job broke");
    await expect(withDiscordToken(grant, async () => Promise.reject(own))).rejects.toBe(own);
    expect(discord.asked().at(-1)).toBe("POST /oauth2/token/revoke");
  });

  test("a revoke that fails is reported without the token, and doesn't undo the job", async () => {
    for (const failure of [() => new Response(`no ${TOKEN}`, { status: 503 }), () => new Error("connection reset")]) {
      report.mockClear();
      discord.but({ "POST /oauth2/token/revoke": failure });
      expect(await withDiscordToken(grant, async () => "done")).toBe("done");
      expect(report).toHaveBeenCalledTimes(1);
      expect(reported()).not.toContain(TOKEN);
    }
  });

  test.each([
    ["refused", () => Response.json({ error: "invalid_grant", hint: TOKEN }, { status: 400 })],
    ["unreachable", () => new Response(TOKEN, { status: 500 })],
    ["unreachable", () => new Response(TOKEN, { status: 429 })],
    ["unreachable", () => new Response("<html>", { status: 200 })],
    ["unreachable", () => new Error("connection reset")],
  ] as const)("an exchange that gives none is %s, and the job doesn't run", async (kind, answer) => {
    discord.but({ "POST /oauth2/token": answer });
    let ran = false;
    const failure = await withDiscordToken(grant, async () => void (ran = true)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DiscordOAuthError);
    expect(failure).toMatchObject({ kind });
    expect(String((failure as Error).stack)).not.toContain(TOKEN);
    expect(ran).toBe(false);
  });

  test("not knowing who said yes, or what is connected, is an error", async () => {
    discord.but({
      "GET /users/@me": () => new Response("", { status: 500 }),
      "GET /users/@me/connections": () => new Response("", { status: 500 }),
    });
    await expect(withDiscordToken(grant, ({ me }) => me())).rejects.toMatchObject({ kind: "unreachable" });
    await expect(withDiscordToken(grant, ({ connections }) => connections())).rejects.toMatchObject({ kind: "unreachable" });
    expect(discord.asked().at(-1)).toBe("POST /oauth2/token/revoke");
  });

  test("tells what is connected, with what is verified", async () => {
    const twitch = { type: "twitch", id: "1001", name: "viewer", verified: true, revoked: false };
    discord.but({ "GET /users/@me/connections": () => Response.json([{ ...twitch, visibility: 0 }]) });
    expect(await withDiscordToken(grant, ({ connections }) => connections())).toEqual([twitch]);
  });
});
