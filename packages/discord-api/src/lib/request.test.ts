import { describe, expect, test } from "bun:test";
import {
  DiscordApi,
  DiscordApiError,
  DiscordErrorCode,
  DiscordForbiddenError,
  DiscordMemberNotFoundError,
  DiscordNotFoundError,
  DiscordRateLimitError,
  DiscordRefusedError,
  DiscordRoleNotFoundError,
  DiscordUnavailableError,
  DiscordUnknownChannelError,
  DiscordUnknownEventError,
  DiscordUnknownGuildError,
  DiscordUnknownMessageError,
  editDiscordChannelMessage,
  getDiscordChannel,
  sendDiscordChannelMessage,
} from "../index";
import { fakeDiscord } from "../test/fake-discord";

const discord = fakeDiscord();
const api = new DiscordApi({ guildId: "1" });
const post = () => sendDiscordChannelMessage("4", { content: "hi" });

/** What a call throws; a call that works fails the test. */
async function failureOf(call: Promise<unknown>): Promise<DiscordApiError> {
  const outcome = await call.then(
    () => "it worked",
    (error: unknown) => error,
  );
  if (!(outcome instanceof DiscordApiError)) throw new Error(`Not a DiscordApiError: ${String(outcome)}`);
  return outcome;
}

describe("what is gone", () => {
  const event = { name: "Stream" };
  test.each([
    ["the server", DiscordErrorCode.UnknownGuild, DiscordUnknownGuildError, () => api.guilds.listRoles()],
    ["the channel", DiscordErrorCode.UnknownChannel, DiscordUnknownChannelError, post],
    ["the message", DiscordErrorCode.UnknownMessage, DiscordUnknownMessageError, () => editDiscordChannelMessage("4", "5", { content: "hi" })],
    ["the member", DiscordErrorCode.UnknownMember, DiscordMemberNotFoundError, () => api.members.assignRole("2", "3")],
    ["the account", DiscordErrorCode.UnknownUser, DiscordMemberNotFoundError, () => api.members.assignRole("2", "3")],
    ["the role", DiscordErrorCode.UnknownRole, DiscordRoleNotFoundError, () => api.members.removeRole("2", "3")],
    ["the event", DiscordErrorCode.UnknownScheduledEvent, DiscordUnknownEventError, () => api.events.edit("6", event)],
  ] as const)("%s", async (_, code, type, call) => {
    discord.refuse(404, code);
    const error = await failureOf(call());
    expect(error).toBeInstanceOf(type);
    expect(error).toBeInstanceOf(DiscordNotFoundError);
    expect(error.kind).toBe("gone");
  });

  test("names the ids, so a log line says which one", async () => {
    discord.refuse(404, DiscordErrorCode.UnknownMessage);
    expect((await failureOf(editDiscordChannelMessage("44", "55", {}))).message).toBe("Discord message 55 in channel 44 no longer exists");
    discord.refuse(404, DiscordErrorCode.UnknownRole);
    expect((await failureOf(api.members.assignRole("22", "33"))).message).toBe("Discord role 33 no longer exists in the guild");
  });

  test("something the request wasn't about is gone, but not one of those", async () => {
    // The category of a new channel, in a request that only names the server.
    discord.refuse(404, DiscordErrorCode.UnknownChannel);
    const error = await failureOf(api.guilds.createChannel({ name: "stats", type: 2, parent_id: "9" }));
    expect(error.constructor).toBe(DiscordNotFoundError);
    expect(error).toMatchObject({ kind: "gone", code: DiscordErrorCode.UnknownChannel });
  });
});

describe("what isn't allowed or accepted", () => {
  test.each([DiscordErrorCode.MissingAccess, DiscordErrorCode.MissingPermissions])("403 with code %p is not allowed", async (code) => {
    discord.refuse(403, code, "Missing Something");
    const error = await failureOf(post());
    expect(error).toBeInstanceOf(DiscordForbiddenError);
    expect(error).toMatchObject({ kind: "not_allowed", code });
    expect(error.message).toBe(`Couldn't send message in channel 4: 403 {"message":"Missing Something","code":${code}}`);
  });

  test("a limit of the server is refused with its code", async () => {
    discord.refuse(400, DiscordErrorCode.MaxScheduledEvents);
    const error = await failureOf(api.events.create({ name: "a", location: "b", scheduled_start_time: "c", scheduled_end_time: "d" }));
    expect(error).toBeInstanceOf(DiscordRefusedError);
    expect(error).toMatchObject({ kind: "refused", status: 400, code: DiscordErrorCode.MaxScheduledEvents });
  });

  test("an address that Discord doesn't have isn't something that is gone", async () => {
    discord.refuse(404, 0, "404: Not Found");
    expect(await failureOf(api.guilds.getMember("2"))).toMatchObject({ kind: "refused", status: 404 });
  });
});

describe("what couldn't be asked", () => {
  test.each([
    ["Discord has trouble", 500, { message: "500: Internal Server Error", code: 0 }],
    ["Discord is down", 503, "<html>upstream connect error</html>"],
    ["our token isn't taken", 401, { message: "401: Unauthorized", code: 0 }],
    ["our address is blocked", 403, { message: "Cloudflare is blocking your request", code: DiscordErrorCode.CloudflareBlock }],
    ["a page in front of Discord refuses", 403, "<html>Access denied</html>"],
    ["a page in front of Discord doesn't know it", 404, "<html>Not found</html>"],
  ])("%s", async (_, status, body) => {
    discord.answer(status, body);
    const error = await failureOf(api.guilds.getMember("2"));
    expect(error).toBeInstanceOf(DiscordUnavailableError);
    expect(error).toMatchObject({ kind: "unavailable", status });
  });

  test("nobody answers", async () => {
    const cause = new TypeError("Unable to connect");
    discord.breakDown(cause);
    const error = await failureOf(post());
    expect(error).toBeInstanceOf(DiscordUnavailableError);
    expect(error).toMatchObject({ kind: "unavailable", status: null, cause });
  });

  test("an answer that isn't JSON", async () => {
    discord.answer(200, "<html>Welcome</html>");
    expect(await failureOf(post())).toMatchObject({ kind: "unavailable", status: 200 });
  });

  test.each([
    ["nothing at all", 204, undefined],
    ["null", 200, "null"],
    ["only text", 200, '"ok"'],
  ])("a read that gets %s", async (_, status, body) => {
    const reads = [
      () => api.guilds.getMember("2"),
      () => api.members.getRoleIds("2"),
      () => api.members.isBanned("2"),
      () => api.invites.getVanity(),
      () => api.guilds.listRoles(),
    ];
    for (const read of reads) {
      discord.answer(status, body);
      expect(await failureOf(read())).toMatchObject({ kind: "unavailable", status });
    }
  });

  test("a long page is cut in the message", async () => {
    discord.answer(502, "x".repeat(20_000));
    expect((await failureOf(post())).message.length).toBeLessThan(600);
  });
});

describe("rate limits", () => {
  test("the wait comes from the answer, then the header, and is a minute without either", async () => {
    discord.answer(429, { message: "slow down", retry_after: 12.5, global: false }, { "retry-after": "99" });
    expect(await failureOf(post())).toMatchObject({ kind: "slow_down", retryAfterSeconds: 12.5 });
    discord.answer(429, "<html>Too many requests</html>", { "retry-after": "900" });
    expect(await failureOf(post())).toMatchObject({ retryAfterSeconds: 900 });
    discord.answer(429, "");
    expect(await failureOf(post())).toMatchObject({ retryAfterSeconds: 60 });
  });

  test("a read waits a short one out", async () => {
    discord.answer(429, { retry_after: 0 });
    discord.answer(429, { retry_after: 0 });
    discord.answer(200, []);
    expect(await api.guilds.listRoles()).toEqual([]);
    expect(discord.seen).toHaveLength(3);
  });

  test("a read gives up after two more tries, or at once when the wait is long", async () => {
    for (let i = 0; i < 3; i++) discord.answer(429, { retry_after: 0 });
    expect(await failureOf(api.guilds.listRoles())).toBeInstanceOf(DiscordRateLimitError);
    expect(discord.seen).toHaveLength(3);
    discord.answer(429, { retry_after: 3.1 });
    expect(await failureOf(api.guilds.listRoles())).toMatchObject({ retryAfterSeconds: 3.1 });
    expect(discord.seen).toHaveLength(4);
  });

  test("a change is never sent again by itself", async () => {
    discord.answer(429, { retry_after: 0 });
    expect(await failureOf(post())).toBeInstanceOf(DiscordRateLimitError);
    expect(discord.seen).toHaveLength(1);
  });
});

describe("the request", () => {
  test("goes out with the bot's token from the settings, or the one that was given", async () => {
    discord.answer(200, []);
    await api.guilds.listRoles();
    expect(discord.last().headers.get("authorization")).toBe(`Bot ${discord.token}`);
    discord.answer(200, []);
    await new DiscordApi({ guildId: "1", botToken: "another" }).guilds.listRoles();
    expect(discord.last().headers.get("authorization")).toBe("Bot another");
  });

  test("says which setting is missing without a token, and asks nothing", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    await expect(post()).rejects.toThrow("DISCORD_BOT_TOKEN is not set");
    expect(discord.seen).toHaveLength(0);
  });

  test("no error holds the token", async () => {
    discord.breakDown(new TypeError("Unable to connect"));
    expect(Bun.inspect(await failureOf(post()))).not.toContain(discord.token);
    discord.refuse(401, 0);
    expect(Bun.inspect(await failureOf(post()))).not.toContain(discord.token);
  });

  test("what somebody typed in a search stays out of the error", async () => {
    discord.refuse(403, DiscordErrorCode.MissingAccess);
    expect((await failureOf(api.guilds.searchMembers("sensitive"))).message).not.toContain("sensitive");
  });

  test("nor in what Bun throws when nobody answers, which holds the address", async () => {
    // A port of this machine that nothing listens on.
    const noAnswer: unknown = await discord.realFetch("http://127.0.0.1:1/search?query=sensitive").catch((error: unknown) => error);
    // "ConnectionRefused" or "ECONNREFUSED", by the version of Bun.
    const { code } = noAnswer as { code?: unknown };
    expect(noAnswer).toMatchObject({ code: expect.stringMatching(/refused/i), path: "http://127.0.0.1:1/search?query=sensitive" });
    discord.breakDown(noAnswer as Error);
    const { cause } = await failureOf(api.guilds.searchMembers("sensitive"));
    expect(cause).toMatchObject({ code, path: "/guilds/1/members/search" });
  });

  test("says which bot is asking, which Discord requires", async () => {
    discord.answer(200, []);
    await api.guilds.listRoles();
    expect(discord.last().headers.get("user-agent")).toMatch(/^DiscordBot \(https:\/\/\S+, [\d.]+\)$/);
  });

  test("an id that isn't one never becomes a request", async () => {
    for (const id of ["", "..", "4/messages", "4?x=1", "@me", "%2e%2e", "4\n"]) {
      await expect(getDiscordChannel(id)).rejects.toThrow("Not a Discord id");
      await expect(new DiscordApi({ guildId: id }).guilds.leave()).rejects.toThrow("Not a Discord id");
    }
    expect(discord.seen).toHaveLength(0);
  });

  test("the audit log reason is encoded, at most 512 characters, and never splits an emoji", async () => {
    const reasonFor = async (reason: string) => {
      discord.answer(204);
      await api.members.assignRole("2", "3", reason);
      return discord.last().headers.get("x-audit-log-reason");
    };
    expect(await reasonFor("Follows naïve-läufer\nsince 2024")).toBe("Follows%20na%C3%AFve-l%C3%A4ufer%0Asince%202024");
    expect(decodeURIComponent((await reasonFor("🎮".repeat(600)))!)).toBe("🎮".repeat(512));
    expect(await reasonFor("cut \ud83c")).toBe("cut%20");
    discord.answer(204);
    await api.members.assignRole("2", "3");
    expect(discord.last().headers.has("x-audit-log-reason")).toBe(false);
  });
});
