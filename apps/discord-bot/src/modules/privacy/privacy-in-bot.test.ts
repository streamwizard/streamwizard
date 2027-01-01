import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Collection } from "discord.js";
import * as bot from "@/test/fake-bot";
import { functions, outage, rowsOf, writes } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";

// In the real bot: what a member gets to see of what we keep about them, and
// what goes when they ask or leave.

const client = await bot.startBot();
const { dropServerCaches } = await import("@/modules/servers/sync-server");
const { TRY_AGAIN } = await import("@/modules/interactions/answers");
const memberList = await import("@/modules/members/member-list");
const { checkOwnServer } = await import("./leavers");

const { MEMBER_ID, OTHER_ID, OWN_SERVER } = bot;
const STREAMER = "90000000000000061";
const COUNTS = { analytics_enabled: true, analytics_members_enabled: true };
const day = (user_id: string, patch = {}) => ({ messages_sent: 400, reactions_added: 5, voice_seconds: 3600, activity_date: "2026-12-01", user_id, ...patch });

function setUp(guildId: string, switches = {}, row = {}): void {
  if (guildId !== OWN_SERVER) linkServer(guildId, row, { voice_enabled: false, ...switches });
  bot.inServer(guildId);
  dropServerCaches(guildId);
}

type Reply = { content?: string; embeds?: { description?: string; fields?: { value: string }[] }[]; components?: { components: { custom_id: string }[] }[]; attachments?: unknown[]; flags?: number };
/** The last thing the member reads, also when it takes the place of an earlier one. */
const lastReply = (): Reply => {
  const body = bot.sent.at(-1)?.body as { data?: Reply } & Reply;
  return body.data ?? body;
};
const buttons = () => lastReply().components?.flatMap(({ components }) => components.map(({ custom_id }) => custom_id));
const list = () => lastReply().embeds?.[0]?.description?.split("\n");
const counting = () => lastReply().embeds?.[0]?.fields?.[0]?.value;

async function privacy(guildId: string, subcommand: string): Promise<void> {
  bot.forgetTraces();
  bot.useCommand(guildId, "privacy", [{ name: subcommand, type: 1, options: [] }]);
  await bot.settle();
}
async function press(guildId: string, customId: string): Promise<void> {
  bot.forgetTraces();
  bot.pressButton(guildId, customId);
  await bot.settle();
}

beforeEach(() => bot.resetBot());

describe("/privacy info", () => {
  test("shows what is there, for one member and one server", async () => {
    setUp(STREAMER, COUNTS);
    rowsOf("discord_daily_activity").push(
      { guild_id: STREAMER, ...day(MEMBER_ID) },
      { guild_id: STREAMER, ...day(MEMBER_ID, { messages_sent: 812, activity_date: "2026-12-02" }) },
      { guild_id: STREAMER, ...day(OTHER_ID) },
      { guild_id: OWN_SERVER, ...day(MEMBER_ID) },
    );
    const ticket = { guild_id: STREAMER, opener_discord_user_id: MEMBER_ID, form_discord_user_id: MEMBER_ID };
    rowsOf("discord_tickets").push({ id: "t1", ...ticket }, { id: "t2", ...ticket });
    rowsOf("discord_invite_joins").push({ guild_id: STREAMER, discord_user_id: MEMBER_ID });
    await privacy(STREAMER, "info");
    expect(bot.sent[0]!.body).toMatchObject({ data: { flags: 64 } });
    expect(list()).toEqual([
      `• How active you are: 1,212 messages, 10 reactions and 2h in voice since <t:${Date.parse("2026-12-01T12:00:00Z") / 1000}:D>`,
      "• Tickets: 2",
      "• How you joined",
    ]);
    expect(counting()).toContain("The people who run this server count");
    expect(buttons()).toEqual(["privacy:delete", "privacy:download"]);
    expect(writes).toEqual([]);
  });

  test.each([
    ["a server that doesn't count per member", {}, {}],
    ["a server whose plan ended", COUNTS, { has_plan: false }],
  ])("works in %s", async (_what, switches, row) => {
    setUp(STREAMER, switches, row);
    await privacy(STREAMER, "info");
    expect(list()).toEqual(["Nothing right now."]);
    expect(counting()).toStartWith("No, this server");
    expect(buttons()).toEqual(["privacy:delete"]);
    rowsOf("discord_daily_activity").push({ guild_id: STREAMER, ...day(MEMBER_ID) });
    await privacy(STREAMER, "info");
    expect(list()![0]).toContain("400 messages");
  });

  test("in our own server says who sees it and for how long", async () => {
    setUp(OWN_SERVER);
    await privacy(OWN_SERVER, "info");
    expect(counting()).toContain("13 months");
    rowsOf("discord_activity_settings").push({ guild_id: OWN_SERVER, tracking_enabled: false });
    await privacy(OWN_SERVER, "info");
    expect(counting()).toStartWith("No, this server");
  });

  test("somebody who said no can go back, and delete what is there again", async () => {
    setUp(STREAMER, COUNTS);
    rowsOf("discord_activity_opt_outs").push({ guild_id: STREAMER, user_id: MEMBER_ID });
    await privacy(STREAMER, "info");
    expect(counting()).toStartWith("No. You said");
    expect(buttons()).toEqual(["privacy:resume", "privacy:download"]);
    rowsOf("discord_guild_members").push({ guild_id: STREAMER, user_id: MEMBER_ID, join_number: 4 });
    await privacy(STREAMER, "info");
    expect(buttons()).toEqual(["privacy:delete", "privacy:resume", "privacy:download"]);
  });

  test("never shows half of it when the database is away", async () => {
    setUp(STREAMER, COUNTS);
    outage.of = (name) => name === "discord_role_grants";
    await privacy(STREAMER, "info");
    expect(lastReply().embeds ?? []).toEqual([]);
    expect(lastReply().content).toBe("Something went wrong running that command.");
  });
});

describe("the buttons, in a streamer's server and in our own", () => {
  test.each([STREAMER, OWN_SERVER])("delete asks first, and deletes for who presses it: %s", async (guildId) => {
    setUp(guildId, COUNTS);
    const erased: unknown[] = [];
    functions.delete_discord_member_activity = (args) => void erased.push(args);
    await press(guildId, "privacy:delete");
    expect(buttons()).toEqual(["privacy:delete-now", "privacy:cancel"]);
    await press(guildId, "privacy:cancel");
    expect(lastReply().content).toBe("Nothing deleted.");
    expect(erased).toEqual([]);

    await press(guildId, "privacy:delete-now");
    expect(erased).toEqual([{ p_guild_id: guildId, p_user_id: MEMBER_ID, p_opt_out: true }]);
    expect(lastReply()).toMatchObject({ content: expect.stringMatching(/^Done\./), components: [] });
  });

  test("a delete that fails says so", async () => {
    setUp(STREAMER, COUNTS);
    outage.of = (name) => name === "delete_discord_member_activity";
    await press(STREAMER, "privacy:delete-now");
    expect(lastReply().content).toBe(TRY_AGAIN);
    expect(bot.reported).toHaveLength(1);
  });

  test("count me again takes them off the list", async () => {
    setUp(STREAMER, COUNTS);
    for (const user_id of [MEMBER_ID, OTHER_ID]) rowsOf("discord_activity_opt_outs").push({ guild_id: STREAMER, user_id });
    await press(STREAMER, "privacy:resume");
    expect(rowsOf("discord_activity_opt_outs").map(({ user_id }) => user_id)).toEqual([OTHER_ID]);
    expect(lastReply().content).toStartWith("You're back in.");
  });

  test("download gives a file, and says so when there is nothing", async () => {
    setUp(STREAMER, {}, { has_plan: false });
    await press(STREAMER, "privacy:download");
    expect(lastReply().content).toStartWith("There is nothing to download");
    rowsOf("discord_daily_activity").push({ guild_id: STREAMER, ...day(MEMBER_ID) });
    await privacy(STREAMER, "download");
    expect(bot.sent[0]!.body).toMatchObject({ data: { flags: 64 } });
    expect(lastReply().attachments).toHaveLength(1);
  });
});

describe("who left our own server while the bot was away", () => {
  const read = spyOn(memberList, "readMemberList");
  const forgotten: unknown[] = [];

  beforeEach(() => {
    forgotten.length = 0;
    bot.inServer(STREAMER);
    linkServer(STREAMER, {}, COUNTS);
    setUp(OWN_SERVER);
    functions.forget_departed_discord_members = (args) => void forgotten.push(args);
  });

  test("is forgotten, but not who joined while the list was read", async () => {
    const guild = client.guilds.cache.get(OWN_SERVER)!;
    const askedAt = new Date();
    const cache = spyOn(guild.members.cache, "filter").mockImplementation(((matches: (member: unknown) => boolean) =>
      new Collection([
        [OTHER_ID, { joinedTimestamp: askedAt.getTime() + 5 }],
        ["1", { joinedTimestamp: askedAt.getTime() - 60_000 }],
      ]).filter(matches)) as never);
    read.mockResolvedValue({ askedAt, memberIds: [MEMBER_ID] });
    await checkOwnServer(client);
    cache.mockRestore();
    expect(forgotten).toEqual([{ p_guild_id: OWN_SERVER, p_member_ids: [MEMBER_ID, OTHER_ID] }]);
  });

  test("nobody is when Discord's list isn't complete", async () => {
    read.mockRejectedValue(new Error("Discord's member list isn't complete: 3 of 400"));
    await checkOwnServer(client);
    expect(forgotten).toEqual([]);
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot privacy: missed leaves"]);
  });
});

describe("the birthday of somebody who leaves", () => {
  const leaves = async (guildId: string) => {
    bot.gateway("GUILD_MEMBER_REMOVE", { guild_id: guildId, user: { id: MEMBER_ID, username: "gone", discriminator: "0" } });
    await bot.settle();
  };

  test.each([
    ["with birthdays off", { birthdays_enabled: false }, {}],
    ["without a plan", {}, { has_plan: false }],
  ])("goes, also %s, and only of that server", async (_what, switches, row) => {
    setUp(STREAMER, switches, row);
    rowsOf("discord_birthdays").push(...[STREAMER, OWN_SERVER].map((guild_id) => ({ guild_id, discord_user_id: MEMBER_ID, month: 5, day: 3 })), { guild_id: STREAMER, discord_user_id: OTHER_ID, month: 5, day: 3 });
    await leaves(STREAMER);
    expect(rowsOf("discord_birthdays")).toMatchObject([{ guild_id: OWN_SERVER }, { discord_user_id: OTHER_ID }]);
  });
});
