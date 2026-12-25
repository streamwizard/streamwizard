import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { User } from "discord.js";
import * as bot from "@/test/fake-bot";
import { fillServer } from "@/test/fill-server";
import { functions, outage, rowsOf, type Row } from "@/test/fake-database";
import { deletePosts } from "@/test/fake-messages";
import { addPanel, categoryIdIn, emptyTickets, joinStreamerServer, panelIdIn, press, resetPanelTest, takeFromBot } from "./test-support";

// What somebody reads when their ticket is closed: "Open a new ticket any
// time." is only in it where that is so.

const client = await bot.startBot();
const { dropServerCaches } = await import("@/modules/servers/sync-server");
const { publishPanel } = await import("./publish-panel");

const { OWN_SERVER, MEMBER_ID, OTHER_ID: STAFF_ID } = bot;
const GUILD = "90000000000000002";
const INVITATION = "Open a new ticket any time.";
const { general, memberRole } = bot.idsIn(GUILD);

const messages: string[] = [];
const fetchUser = spyOn(client.users, "fetch");

const settingsOf = (guildId = GUILD) => rowsOf("discord_ticket_settings").find(({ guild_id }) => guild_id === guildId)!;
const categoryRow = (slug: "bug" | "question") => rowsOf("discord_ticket_categories").find(({ id }) => id === categoryIdIn(GUILD, slug))!;

beforeEach(async () => {
  resetPanelTest();
  joinStreamerServer(GUILD);
  bot.inServer(OWN_SERVER);
  fillServer(OWN_SERVER);
  for (const id of [GUILD, OWN_SERVER]) {
    bot.servers.get(id)!.members.set(STAFF_ID, [bot.idsIn(id).managerRole]);
    bot.gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(id, STAFF_ID));
    settingsOf(id).dm_on_close = true;
    dropServerCaches(id);
  }
  // Without the question how it went, which comes after this text.
  for (const row of rowsOf("discord_ticket_categories")) row.feedback_enabled = false;
  emptyTickets();
  let last = 0;
  functions.next_ticket_number = () => ++last;
  addPanel(GUILD);
  await publishPanel({ guild: client.guilds.cache.get(GUILD)!, panelId: panelIdIn(GUILD), channelId: general, userId: "owner" });
  messages.length = 0;
  fetchUser.mockResolvedValue({ send: async ({ content }: { content: string }) => void messages.push(content) } as unknown as User);
  bot.forgetTraces();
});
afterEach(() => fetchUser.mockReset());

/** Somebody opens a ticket, something changes, and staff close the ticket. What the opener reads then. */
async function closedAfter(change: () => void, guildId = GUILD, button = `ticket-panel:${panelIdIn(GUILD)}:bug`): Promise<string> {
  press(guildId, button);
  await bot.settle();
  const ticket = rowsOf("discord_tickets").find(({ guild_id }) => guild_id === guildId)!;
  change();
  dropServerCaches(guildId);
  await bot.settle();
  press(guildId, "ticket:close-confirm", { userId: STAFF_ID, channelId: String(ticket.channel_id) });
  await bot.settle();
  expect(ticket.status).toBe("closed");
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain("The conversation is attached.");
  return messages[0]!;
}

const save = (row: Row, patch: Row) => () => void Object.assign(row, patch);
const roles = (ids: string[]) => {
  bot.servers.get(GUILD)!.members.set(MEMBER_ID, ids);
  bot.gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(GUILD, MEMBER_ID));
};

test("they can open another one: it says so", async () => {
  expect(await closedAfter(() => {})).toContain(INVITATION);
});

test("what passes by itself doesn't change that", async () => {
  expect(
    await closedAfter(() => {
      settingsOf().max_open_per_user = 1;
      for (const slug of ["bug", "question"] as const) Object.assign(categoryRow(slug), { cooldown_seconds: 3600, total_limit: 1 });
    }),
  ).toContain(INVITATION);
});

test("one subject they may pick is enough", async () => {
  expect(
    await closedAfter(() => {
      Object.assign(categoryRow("bug"), { enabled: false });
      Object.assign(categoryRow("question"), { required_role_ids: [memberRole] });
      roles([memberRole]);
    }),
  ).toContain(INVITATION);
});

const IMPOSSIBLE: [string, () => void][] = [
  ["tickets were switched off", () => save(settingsOf(), { enabled: false })()],
  ["the server has no plan any more", () => save(rowsOf("discord_servers")[0]!, { has_plan: false })()],
  [
    "they were blocked",
    () => {
      settingsOf().blocked_role_ids = [memberRole];
      roles([memberRole]);
    },
  ],
  [
    "they left, which closes it",
    () => {
      bot.servers.get(GUILD)!.members.delete(MEMBER_ID);
      bot.gateway("GUILD_MEMBER_REMOVE", { guild_id: GUILD, user: { id: MEMBER_ID, username: "user-2", discriminator: "0", avatar: null } });
    },
  ],
  ["the panel was taken away", () => save(rowsOf("discord_ticket_panels")[0]!, { channel_id: null, message_ids: [] })()],
  ["somebody deleted the panel in Discord", () => deletePosts(general)],
  ["everything on the panel was switched off", () => (["bug", "question"] as const).forEach((slug) => save(categoryRow(slug), { enabled: false })())],
  ["everything on it needs a role they don't have", () => (["bug", "question"] as const).forEach((slug) => save(categoryRow(slug), { required_role_ids: [memberRole] })())],
  ["the bot can't make channels any more", () => takeFromBot(GUILD, 1n << 4n)],
];

test.each(IMPOSSIBLE)("%s: it promises nothing", async (_name, change) => {
  const text = await closedAfter(change);
  expect(text).not.toContain("Open a new ticket");
  expect(text).toEndWith("The conversation is attached.");
});

test("a database that doesn't answer is no reason to promise it, nor to keep the conversation from them", async () => {
  expect(await closedAfter(() => (outage.of = (name) => name === "discord_ticket_panels"))).not.toContain(INVITATION);
  expect(bot.reported.map(({ area }) => area)).toContain("discord-bot tickets: can they open another");
});

test("a streamer's own words stay as they are", async () => {
  const closeDm = "The conversation is attached. Need us again? Ask in #help.";
  expect(await closedAfter(() => Object.assign(settingsOf(), { enabled: false, messages: { closeDm } }))).toBe(closeDm);
});

test("in StreamWizard's own server the text is always the whole one", async () => {
  expect(await closedAfter(save(settingsOf(OWN_SERVER), { enabled: false }), OWN_SERVER, "ticket:create:bug")).toContain(INVITATION);
});
