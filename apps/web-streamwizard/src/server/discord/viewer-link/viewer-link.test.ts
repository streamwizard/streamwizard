import { afterAll, afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as viewers from "@repo/supabase/queries/discord/servers/viewers";
import { env } from "@/lib/env";
import { resetLookupLimits } from "@/lib/twitch/lookup-limits";
import { fakeCookieJar } from "../../../../test/cookie-jar";
import { fakeDiscord } from "../../../../test/fake-discord";

// A viewer who goes to Discord and comes back, with a browser's cookies, a
// Discord and a Twitch that are ours. The connections are in a list here.

Object.assign(env, {
  NODE_ENV: "production",
  NEXT_PUBLIC_BASE_URL: "https://streamwizard.test",
  DISCORD_CLIENT_ID: "500000000000000001",
  DISCORD_CLIENT_SECRET: "client-secret",
});

const COOKIE = "__Host-discord-viewer";
const ME = "500000000000000011";
const OTHER = "500000000000000012";
const CONNECT = "https://streamwizard.test/auth/callback/discord/viewer-link";
const DISCONNECT = "https://streamwizard.test/auth/callback/discord/viewer-unlink";

const browser = await fakeCookieJar();
let address = 0;
const { cookies, ...restOfHeaders } = await import("next/headers");
mock.module("next/headers", () => ({ ...restOfHeaders, cookies, headers: async () => new Headers({ "x-forwarded-for": `198.51.100.${address}` }) }));

const askTwitch = mock(async (ids: string[]) =>
  // Twitch knows everybody's current name, and leaves out who is gone.
  ids.filter((id) => id !== "404").map((id) => ({ id, login: `viewer_${id}`, display_name: `Viewer_${id}` })),
);
const realTwitch = { ...(await import("@repo/twitch-api")) };
mock.module("@repo/twitch-api", () => ({
  ...realTwitch,
  TwitchApi: class {
    search = { lookupUsers: askTwitch };
  },
}));

const { discordBot } = await import("../servers/bot");
const { GET: start } = await import("@/app/(auth)/auth/link/discord/viewer-link/route");
const { GET: startUndo } = await import("@/app/(auth)/auth/link/discord/viewer-unlink/route");
const { GET: back } = await import("@/app/(auth)/auth/callback/discord/viewer-link/route");
const { GET: backUndo } = await import("@/app/(auth)/auth/callback/discord/viewer-unlink/route");
const { saveViewerLink, removeViewerLink } = await import("@/actions/discord/viewer-link");
const { loadViewerChoice, loadViewerDisconnect } = await import("./viewer-link");
const { readStep } = await import("./step");

const discord = fakeDiscord();
const report = spyOn(sentry, "reportError");
const tellBot = spyOn(discordBot, "viewerLinked");
const find = spyOn(viewers, "getViewerLink");
const link = spyOn(viewers, "linkViewer");
const unlink = spyOn(viewers, "unlinkViewer");
const spies = [report, tellBot, find, link, unlink];

/** Twitch account by Discord account: what the database holds. */
const saved = new Map<string, string>();
let connections: object[] = [];
const twitch = (id: string, changed: object = {}) => ({ type: "twitch", id, name: `old_name_${id}`, verified: true, revoked: false, ...changed });

beforeEach(() => {
  address++;
  browser.clear();
  saved.clear();
  resetLookupLimits();
  askTwitch.mockClear();
  connections = [twitch("1001")];
  discord.answer({
    "POST /oauth2/token": () => Response.json({ access_token: "SECRET-access-token", token_type: "Bearer" }),
    "POST /oauth2/token/revoke": () => Response.json({}),
    "GET /users/@me": () => Response.json({ id: ME }),
    "GET /users/@me/connections": () => Response.json(connections),
  });
  for (const spy of spies) spy.mockReset();
  report.mockReturnValue(undefined);
  tellBot.mockResolvedValue({ ok: true, data: { ok: true } });
  find.mockImplementation(async (_, account) => {
    const row = [...saved].find(([mine, theirs]) => ("discordUserId" in account ? mine === account.discordUserId : theirs === account.twitchUserId));
    return row ? ({ discord_user_id: row[0], twitch_user_id: row[1], twitch_display_name: `Viewer_${row[1]}` } as never) : null;
  });
  link.mockImplementation(async (_, { discordUserId, twitchUserId }) => {
    if (saved.get(discordUserId) === twitchUserId) return false;
    for (const [mine, theirs] of saved) if (theirs === twitchUserId) saved.delete(mine);
    saved.set(discordUserId, twitchUserId);
    return true;
  });
  unlink.mockImplementation(async (_, account) => "discordUserId" in account && saved.delete(account.discordUserId));
});
afterEach(() => setSystemTime());
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  discord.restore();
  mock.module("@repo/twitch-api", () => realTwitch);
  browser.restore();
});

type Route = (request: Request) => Promise<Response>;
const go = async (route: Route, url: string, headers: HeadersInit = {}) => {
  const answer = await route(new Request(url, { headers }));
  return answer.headers.get("location")!.replace("https://streamwizard.test", "");
};
/** Presses the button and says yes at Discord, or gives Discord's other answer. */
async function visit(leave: Route = start, answer: Record<string, string> = { code: "the-code" }): Promise<string> {
  const screen = new URL(await go(leave, "https://internal/auth/link", { "sec-fetch-site": "same-origin" }));
  const { state, redirect_uri } = Object.fromEntries(screen.searchParams);
  return `${redirect_uri}?${new URLSearchParams({ state: state!, iss: "https://discord.com", ...answer })}`;
}
const connectAt = async (answer?: Record<string, string>) => go(back, await visit(start, answer));
const undoAt = async (answer?: Record<string, string>) => go(backUndo, await visit(startUndo, answer));

/** Where a server action sends the browser. */
async function landing(action: Promise<void>): Promise<string> {
  try {
    await action;
  } catch (error) {
    const [kind, , path] = String((error as { digest?: unknown }).digest).split(";");
    if (kind === "NEXT_REDIRECT") return path!;
    throw error;
  }
  throw new Error("the action stayed on the page");
}
const formWith = (twitchUserId?: string) => {
  const form = new FormData();
  if (twitchUserId) form.set("twitchUserId", twitchUserId);
  return form;
};
const pick = (twitchUserId?: string) => landing(saveViewerLink(formWith(twitchUserId)));
const confirm = (twitchUserId?: string) => landing(removeViewerLink(formWith(twitchUserId)));

describe("connecting", () => {
  test("asks Discord who they are and what is connected, and nothing more", async () => {
    const screen = new URL(await go(start, "https://internal/auth/link", { "sec-fetch-site": "same-origin" }));
    expect(screen.origin + screen.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(screen.searchParams.get("scope")).toBe("identify connections");
    expect(screen.searchParams.get("redirect_uri")).toBe(CONNECT);
  });

  test("only starts from our own page, where it says what happens", async () => {
    for (const from of ["cross-site", "same-site", "none"]) {
      expect(await go(start, "https://internal/auth/link", { "sec-fetch-site": from })).toBe("/discord/link");
      expect(await go(startUndo, "https://internal/auth/link", { "sec-fetch-site": from })).toBe("/discord/link/disconnect");
    }
    expect(browser.written).toEqual([]);
  });

  test("saves the one Twitch account by its current name, tells the bot, and ends Discord's token", async () => {
    expect(await connectAt()).toBe("/discord/link/connected");
    expect(link.mock.calls.map(([, input]) => input)).toEqual([
      { discordUserId: ME, twitchUserId: "1001", twitchLogin: "viewer_1001", twitchDisplayName: "Viewer_1001" },
    ]);
    expect(tellBot.mock.calls).toEqual([[ME]]);
    expect(discord.asked().at(-1)).toBe("POST /oauth2/token/revoke");
    expect(await readStep("connected")).toEqual({ step: "connected", name: "Viewer_1001", isNew: true });
    expect(JSON.stringify(browser.written)).not.toContain("SECRET");
  });

  test("the same pair again is no question and says so", async () => {
    saved.set(ME, "1001");
    expect(await connectAt()).toBe("/discord/link/connected");
    expect(await readStep("connected")).toMatchObject({ isNew: false });
  });

  test("a connection that Discord doesn't vouch for doesn't count", async () => {
    connections = [twitch("1001", { verified: false }), twitch("1002", { revoked: true }), { ...twitch("1003"), type: "youtube" }, twitch("404")];
    expect(await connectAt()).toBe("/discord/link?result=no_twitch");
    expect(askTwitch.mock.calls).toEqual([[["404"]]]);
    connections = [];
    expect(await connectAt()).toBe("/discord/link?result=no_twitch");
    expect(link).not.toHaveBeenCalled();
  });

  test("somebody with more than one account picks, and only from those", async () => {
    connections = [twitch("1001"), twitch("1002", { verified: false }), twitch("1003")];
    expect(await connectAt()).toBe("/discord/link/choose");
    expect(link).not.toHaveBeenCalled();
    expect(await loadViewerChoice()).toEqual({
      accounts: [
        { id: "1001", name: "Viewer_1001", connected: null },
        { id: "1003", name: "Viewer_1003", connected: null },
      ],
      current: null,
    });
    for (const other of ["1002", "9999", undefined]) expect(await pick(other)).toBe("/discord/link/choose");
    expect(link).not.toHaveBeenCalled();
    expect(await pick("1003")).toBe("/discord/link/connected");
    expect([...saved]).toEqual([[ME, "1003"]]);
    expect(tellBot).toHaveBeenCalledTimes(1);
    // And back in the browser: the question is over, the answer stands.
    expect(await loadViewerChoice()).toEqual({ goTo: "/discord/link/connected" });
  });

  test("an answer counts once, also when the browser sends the old cookie again", async () => {
    connections = [twitch("1001"), twitch("1003")];
    await connectAt();
    const cookie = browser.values.get(COOKIE)!;
    await pick("1003");
    browser.values.set(COOKIE, cookie);
    expect(await pick("1001")).toBe("/discord/link?result=expired");
    expect(await loadViewerChoice()).toEqual({ goTo: "/discord/link?result=expired" });
    expect([...saved]).toEqual([[ME, "1003"]]);
  });

  test("asks before it ends another connection", async () => {
    saved.set(ME, "1002").set(OTHER, "1001");
    expect(await connectAt()).toBe("/discord/link/choose");
    expect(await loadViewerChoice()).toEqual({
      accounts: [{ id: "1001", name: "Viewer_1001", connected: "elsewhere" }],
      current: { id: "1002", name: "Viewer_1002" },
    });
    expect([...saved]).toEqual([[ME, "1002"], [OTHER, "1001"]]);
    expect(await pick("1001")).toBe("/discord/link/connected");
    expect([...saved]).toEqual([[ME, "1001"]]);
  });

  test("marks the account that is connected now", async () => {
    saved.set(ME, "1003");
    connections = [twitch("1001"), twitch("1003")];
    expect(await connectAt()).toBe("/discord/link/choose");
    expect(await loadViewerChoice()).toMatchObject({ accounts: [{ connected: null }, { id: "1003", connected: "now" }], current: { id: "1003" } });
  });

  test.each([
    ["they said no", async () => connectAt({ error: "access_denied" }), "cancelled"],
    ["Discord sent something else", async () => connectAt({ error: "invalid_scope" }), "refused"],
    ["it isn't Discord's answer", async () => connectAt({ code: "the-code", iss: "https://elsewhere.test" }), "refused"],
    ["the address was opened without a visit", async () => go(back, CONNECT), "expired"],
    ["Discord refuses the code", async () => (discord.but({ "POST /oauth2/token": () => new Response("", { status: 400 }) }), connectAt()), "refused"],
    ["Discord doesn't answer", async () => (discord.but({ "POST /oauth2/token": () => new Error("offline") }), connectAt()), "discord_down"],
    ["Discord doesn't say what is connected", async () => (discord.but({ "GET /users/@me/connections": () => new Response("", { status: 500 }) }), connectAt()), "discord_down"],
    ["Twitch doesn't answer", async () => (askTwitch.mockRejectedValueOnce(new Error("offline")), connectAt()), "twitch_down"],
    ["the database doesn't answer", async () => (find.mockRejectedValueOnce(new Error("offline")), connectAt()), "failed"],
    ["saving fails", async () => (link.mockRejectedValueOnce(new Error("offline")), connectAt()), "failed"],
  ])("says why nothing was connected when %s", async (_, attempt, result) => {
    expect(await attempt()).toBe(`/discord/link?result=${result}`);
    expect([...saved]).toEqual([]);
    expect(tellBot).not.toHaveBeenCalled();
  });

  test("an answer that comes back in another browser is refused, and works again from there", async () => {
    const answer = await visit();
    browser.clear();
    expect(await go(back, answer)).toBe("/discord/link?result=expired");
    expect(discord.calls).toEqual([]);
    expect(await connectAt()).toBe("/discord/link/connected");
  });

  test("the bot being down doesn't stop it", async () => {
    tellBot.mockResolvedValue({ ok: false, reason: "unreachable", error: "Couldn't reach the bot." });
    expect(await connectAt()).toBe("/discord/link/connected");
    expect([...saved]).toEqual([[ME, "1001"]]);
  });

  test("one address can't keep Discord busy", async () => {
    const answers: string[] = [];
    for (let n = 0; n < 61; n++) answers.push(await go(start, "https://internal/auth/link"));
    expect(answers.filter((where) => where.startsWith("https://discord.com/"))).toHaveLength(60);
    expect(answers.at(-1)).toBe("/discord/link?result=busy");
    address++;
    expect(await go(start, "https://internal/auth/link")).toStartWith("https://discord.com/");
  });
});

describe("what Discord said, between two pages", () => {
  const choose = async () => {
    connections = [twitch("1001"), twitch("1003")];
    await connectAt();
    return browser.values.get(COOKIE)!;
  };

  test("is out of reach for scripts and other sites, for ten minutes", async () => {
    await choose();
    const { options } = browser.written.findLast(({ name }) => name === COOKIE)!;
    expect(options).toEqual({ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 600 });
    setSystemTime(new Date(Date.now() + 10 * 60_000 + 1));
    expect(await pick("1001")).toBe("/discord/link?result=expired");
  });

  test("counts only as we wrote it", async () => {
    const [payload, signature] = (await choose()).split(".") as [string, string];
    const changed = Buffer.from(Buffer.from(payload, "base64url").toString().replaceAll("1001", "7777")).toString("base64url");
    for (const cookie of [`${changed}.${signature}`, changed, `${changed}.`, `${payload}.${signature.slice(0, -4)}`, "", "nonsense"]) {
      browser.values.set(COOKIE, cookie);
      expect(await pick("7777")).toBe("/discord/link?result=expired");
      expect(await loadViewerChoice()).toEqual({ goTo: "/discord/link?result=expired" });
    }
    expect([...saved]).toEqual([]);
  });

  test("is for one purpose", async () => {
    saved.set(ME, "1001");
    expect(await undoAt()).toBe("/discord/link/disconnect/confirm");
    expect(await pick("1001")).toBe("/discord/link?result=expired");
    await choose();
    expect(await confirm("1001")).toBe("/discord/link/disconnect?result=expired");
    expect([...saved]).toEqual([[ME, "1001"]]);
  });
});

describe("disconnecting", () => {
  test("asks Discord only who they are, shows what is connected, and ends it once they confirm", async () => {
    saved.set(ME, "1001").set(OTHER, "1002");
    const screen = new URL(await go(startUndo, "https://internal/auth/link"));
    expect(screen.searchParams.get("scope")).toBe("identify");
    expect(screen.searchParams.get("redirect_uri")).toBe(DISCONNECT);

    expect(await undoAt()).toBe("/discord/link/disconnect/confirm");
    expect(discord.asked()).toEqual(["POST /oauth2/token", "GET /users/@me", "POST /oauth2/token/revoke"]);
    expect(await loadViewerDisconnect()).toEqual({ id: "1001", name: "Viewer_1001" });
    expect(unlink).not.toHaveBeenCalled();

    expect(await confirm("1001")).toBe("/discord/link/disconnect?result=disconnected");
    expect([...saved]).toEqual([[OTHER, "1002"]]);
    expect(await confirm("1001")).toBe("/discord/link/disconnect?result=expired");
  });

  test("ends only the connection the page named", async () => {
    saved.set(ME, "1001");
    await undoAt();
    // On another device they switched in the meantime.
    saved.set(ME, "1002");
    for (const shown of ["1001", undefined]) expect(await confirm(shown)).toBe("/discord/link/disconnect/confirm");
    expect([...saved]).toEqual([[ME, "1002"]]);
    expect(await loadViewerDisconnect()).toEqual({ id: "1002", name: "Viewer_1002" });
    expect(await confirm("1002")).toBe("/discord/link/disconnect?result=disconnected");
    expect([...saved]).toEqual([]);
  });

  test("says so when there is nothing to disconnect", async () => {
    expect(await undoAt()).toBe("/discord/link/disconnect?result=not_connected");
    saved.set(ME, "1001");
    await undoAt();
    saved.clear();
    expect(await loadViewerDisconnect()).toEqual({ goTo: "/discord/link/disconnect?result=not_connected" });
    expect(await confirm("1001")).toBe("/discord/link/disconnect?result=not_connected");
  });

  test.each([
    ["they said no", async () => undoAt({ error: "access_denied" }), "cancelled"],
    ["the address was opened without a visit", async () => go(backUndo, DISCONNECT), "expired"],
    ["Discord doesn't say who they are", async () => (discord.but({ "GET /users/@me": () => new Error("offline") }), undoAt()), "discord_down"],
    ["the database doesn't answer", async () => (find.mockRejectedValueOnce(new Error("offline")), undoAt()), "failed"],
    [
      "deleting fails",
      async () => {
        await undoAt();
        unlink.mockRejectedValueOnce(new Error("offline"));
        return confirm("1001");
      },
      "failed",
    ],
  ])("says why nothing changed when %s", async (_, attempt, result) => {
    saved.set(ME, "1001");
    expect(await attempt()).toBe(`/discord/link/disconnect?result=${result}`);
    expect([...saved]).toEqual([[ME, "1001"]]);
  });
});
