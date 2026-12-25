import { beforeEach, describe, expect, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { functions, rowsOf, type Row } from "@/test/fake-database";
import { postsIn } from "@/test/fake-messages";
import { addPanel, categoryIdIn, emptyTickets, joinStreamerServer, panelIdIn, press, resetPanelTest } from "./test-support";

// What a streamer sets on the Tickets tab, and what members notice of it.

await bot.startBot();
const { dropServerCaches } = await import("@/modules/servers/sync-server");

const { MEMBER_ID, OWNER_ID, OTHER_ID: STAFF_ID } = bot;
const GUILD = "90000000000000002";
const PANEL = `ticket-panel:${panelIdIn(GUILD)}`;

const settings = () => rowsOf("discord_ticket_settings").find(({ guild_id }) => guild_id === GUILD)!;
const subject = () => rowsOf("discord_ticket_categories").find(({ id }) => id === categoryIdIn(GUILD, "bug"))!;
const openTickets = () => rowsOf("discord_tickets").filter(({ status }) => status === "open");

/** Something was saved on the dashboard. */
function save(row: Row, patch: Row): void {
  Object.assign(row, patch);
  dropServerCaches(GUILD);
}

beforeEach(async () => {
  resetPanelTest();
  joinStreamerServer(GUILD);
  bot.servers.get(GUILD)!.members.set(STAFF_ID, [bot.idsIn(GUILD).managerRole]);
  bot.gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(GUILD, STAFF_ID));
  dropServerCaches(GUILD);
  emptyTickets();
  let last = 0;
  functions.next_ticket_number = () => ++last;
  addPanel(GUILD);
  await bot.settle();
  bot.forgetTraces();
});

describe("a limit for everybody together", () => {
  const pressAll = async (people: string[]) => {
    for (const userId of people) press(GUILD, `${PANEL}:bug`, { userId });
    await bot.settle();
  };

  test("holds when people press at the same moment", async () => {
    save(subject(), { total_limit: 1 });
    await pressAll([MEMBER_ID, OWNER_ID]);
    expect(openTickets()).toHaveLength(1);
    expect(bot.sent.filter(({ body }) => JSON.stringify(body ?? "").includes("full right now"))).toHaveLength(1);
  });

  test("lets in as many as it says", async () => {
    save(subject(), { total_limit: 2 });
    await pressAll([MEMBER_ID, OWNER_ID, STAFF_ID]);
    expect(openTickets()).toHaveLength(2);
  });

  test("somebody who presses twice still gets one ticket", async () => {
    save(subject(), { total_limit: 5 });
    await pressAll([MEMBER_ID, MEMBER_ID]);
    expect(openTickets()).toHaveLength(1);
  });

  test("off again: everybody can open one", async () => {
    save(subject(), { total_limit: 1 });
    save(subject(), { total_limit: null });
    await pressAll([MEMBER_ID, OWNER_ID, STAFF_ID]);
    expect(openTickets()).toHaveLength(3);
  });
});

describe("who gets a ping", () => {
  const { memberRole, managerRole } = bot.idsIn(GUILD);
  const pinged = async () => {
    press(GUILD, `${PANEL}:bug`);
    await bot.settle();
    const { content, allowed_mentions } = postsIn(String(openTickets()[0]!.channel_id))[0]!.body as { content?: string; allowed_mentions?: unknown };
    return { content, allowed_mentions };
  };
  const only = (roleId: string) => ({ content: `<@${MEMBER_ID}> <@&${roleId}>`, allowed_mentions: { users: [MEMBER_ID], roles: [roleId] } });

  test("the roles of the subject, and nobody else", async () => {
    save(subject(), { ping_role_ids: [memberRole] });
    expect(await pinged()).toEqual(only(memberRole));
  });

  test.each([["without roles of its own", []], ["when its role was deleted in Discord", [`${GUILD}98`]]])("the team, %s", async (_name, ping_role_ids) => {
    save(subject(), { ping_role_ids });
    expect(await pinged()).toEqual(only(managerRole));
  });
});

test("members who may ask to close a ticket can also ask it in one that was open already", async () => {
  press(GUILD, `${PANEL}:bug`);
  await bot.settle();
  const [ticket] = openTickets();
  const channelId = String(ticket!.channel_id);
  save(settings(), { close_mode: "request" });

  press(GUILD, "ticket:close", { channelId });
  await bot.settle();
  const { data } = bot.sent.at(-1)!.body as { data: { components: { components: { custom_id: string }[] }[] } };
  const [button] = data.components[0]!.components;
  press(GUILD, button!.custom_id, { channelId });
  await bot.settle();
  expect(ticket).toMatchObject({ status: "open", close_requested_by: MEMBER_ID });
});
