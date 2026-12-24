import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { ChannelType, type Client, type Guild } from "discord.js";
import { Hono } from "hono";
import { createAnnouncement } from "@repo/discord-message";
import * as sentry from "@repo/sentry";
import * as queries from "@repo/supabase/queries/discord/announcements";
import type { AppEnv } from "../../http/types";

// What happens when the message went out, but saving that fails. Posting it
// from web-admin and the scheduler share this.

const ID = "a1100000-0000-4000-8000-000000000871";
const dbDown = { message: "connection refused", code: "08006" };

const send = mock(async (_payload: unknown) => ({ id: "message-1" }));
const edit = mock(async (id: string, _payload: unknown) => ({ id }));
const channel = {
  id: "100",
  name: "news",
  type: ChannelType.GuildText,
  permissionsFor: () => ({ has: () => true }),
  send,
  messages: { edit },
};
const guild = {
  id: "guild",
  name: "StreamWizard",
  memberCount: 3,
  members: { me: {} },
  channels: { fetch: async () => channel },
} as unknown as Guild;
const row = {
  id: ID,
  guild_id: guild.id,
  channel_id: channel.id,
  message_id: null as string | null,
  status: "draft",
  draft: { ...createAnnouncement(), title: "News", body: "Hello all." },
};

const report = spyOn(sentry, "reportError");
const sleep = spyOn(Bun, "sleep");
const load = spyOn(queries, "getAnnouncement");
const record = spyOn(queries, "recordAnnouncementPosted");
const markFailed = spyOn(queries, "markAnnouncementFailed");
const claim = spyOn(queries, "claimAnnouncement");
const listDue = spyOn(queries, "listDueAnnouncements");
spyOn(queries, "failStalePosting").mockResolvedValue(0);

// Read when the scheduler is loaded. Only the id of our own server matters here.
Object.assign(process.env, {
  NODE_ENV: "development",
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SECRET_KEY: "test",
  DISCORD_BOT_TOKEN: "test",
  DISCORD_CLIENT_ID: "test",
  DISCORD_GUILD_ID: guild.id,
  NEXT_PUBLIC_BASE_URL: "https://streamwizard.test",
});

const { announcementRoutes } = await import("../../http/routes/announcements");
const { startAnnouncementScheduler, stopAnnouncementScheduler } = await import("./scheduler");

beforeEach(() => {
  report.mockReset().mockReturnValue(undefined);
  sleep.mockReset().mockResolvedValue(undefined);
  load.mockReset().mockResolvedValue(row as never);
  record.mockReset().mockResolvedValue(undefined);
  markFailed.mockReset().mockResolvedValue(undefined);
  claim.mockReset().mockResolvedValue({ ...row, status: "posting" } as never);
  listDue.mockReset().mockResolvedValue([row] as never);
  send.mockClear();
  edit.mockClear();
});
afterAll(() => {
  mock.restore();
});

describe("Post now", () => {
  async function postNow() {
    const app = new Hono<AppEnv>();
    app.use(async (c, next) => {
      c.set("guild", guild);
      await next();
    });
    app.route("/", announcementRoutes);
    const res = await app.request(`/announcements/${ID}/post`, { method: "POST" });
    return { status: res.status, body: (await res.json()) as { error?: string; messageId?: string } };
  }

  test("a save that fails once is tried again, and the message goes out once", async () => {
    record.mockRejectedValueOnce(dbDown);
    expect(await postNow()).toMatchObject({ status: 200, body: { messageId: "message-1" } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(record.mock.calls.map((args) => args[3].message_id)).toEqual(["message-1", "message-1"]);
    expect(report).not.toHaveBeenCalled();
  });

  test("when saving keeps failing the admin hears that it is posted", async () => {
    record.mockRejectedValue(dbDown);
    const { status, body } = await postNow();
    expect(status).toBe(500);
    expect(body.error).toContain("It's posted in #news");
    expect(body.error).not.toContain("rejected");
    expect(record).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(1);
  });

  test("an update of a message that is already there says that it can be done again", async () => {
    load.mockResolvedValue({ ...row, message_id: "old", status: "posted" } as never);
    record.mockRejectedValue(dbDown);
    expect((await postNow()).body.error).toContain("The message in #news is updated");
    expect(edit.mock.calls.map(([id]) => id)).toEqual(["old"]);
    expect(send).not.toHaveBeenCalled();
  });

  test("a message Discord turned down still says so", async () => {
    send.mockRejectedValueOnce(new Error("Invalid form body"));
    const { status, body } = await postNow();
    expect(status).toBe(502);
    expect(body.error).toContain("Discord rejected the announcement");
    expect(record).not.toHaveBeenCalled();
  });
});

describe("the scheduler", () => {
  async function runOnce(): Promise<string> {
    const failed = new Promise<string>((resolve) => {
      markFailed.mockImplementation(async (_client, _guildId, _id, message) => resolve(message));
    });
    const servers = [guild, { ...guild, id: "server-of-a-streamer" }];
    const client = { guilds: { cache: new Map(servers.map((server) => [server.id, server])) } } as unknown as Client<true>;
    startAnnouncementScheduler(client);
    const message = await failed;
    await stopAnnouncementScheduler();
    return message;
  }

  test("leaves on the row that it is posted when saving keeps failing", async () => {
    record.mockRejectedValue(dbDown);
    const message = await runOnce();
    expect(message).toContain("It's posted in #news");
    expect(message).not.toContain("rejected");
    expect(send).toHaveBeenCalledTimes(1);
    expect(record.mock.calls.map((args) => args[4])).toEqual(["posting", "posting", "posting"]);
  });

  test("still says it when Discord turned the message down", async () => {
    send.mockRejectedValueOnce(new Error("Invalid form body"));
    expect(await runOnce()).toContain("Discord rejected the message");
    expect(record).not.toHaveBeenCalled();
  });

  test("asks only for what our own server has scheduled", async () => {
    send.mockRejectedValueOnce(new Error("Invalid form body"));
    await runOnce();
    expect(listDue.mock.calls.map((args) => args[1])).toEqual([[guild.id]]);
  });
});
