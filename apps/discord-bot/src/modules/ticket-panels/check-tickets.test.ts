import { beforeEach, describe, expect, test } from "bun:test";
import { ChannelType, PermissionFlagsBits } from "discord.js";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { postsIn, refusal } from "@/test/fake-messages";
import { addPanel, categoryIdIn, joinStreamerServer, panelIdIn, problemsIn, resetPanelTest, startPanelBot, takeFromBot } from "./test-support";

const client = await startPanelBot();
const { checkTickets } = await import("./check-tickets");
const { publishPanel } = await import("./publish-panel");
const { invalidateTicketConfig } = await import("@/lib/tickets/config");
const { dropServerAccess } = await import("@/modules/servers/access");

const GUILD = "90000000000000002";
const OTHER_GUILD = "90000000000000003";
const ids = bot.idsIn(GUILD);
const PANEL = panelIdIn(GUILD);

const settings = () => rowsOf("discord_ticket_settings").find(({ guild_id }) => guild_id === GUILD)!;
const category = (slug: "bug" | "question") => rowsOf("discord_ticket_categories").find(({ id }) => id === categoryIdIn(GUILD, slug))!;

/** The problems after something was saved. */
async function check(): Promise<string[]> {
  invalidateTicketConfig(GUILD);
  dropServerAccess(GUILD);
  await checkTickets(client.guilds.cache.get(GUILD)!);
  return problemsIn(GUILD);
}

const postPanel = () => publishPanel({ guild: client.guilds.cache.get(GUILD)!, panelId: PANEL, channelId: ids.general, userId: `owner-of-${GUILD}` });

beforeEach(() => {
  resetPanelTest();
  joinStreamerServer(GUILD);
});

test("a server where tickets work has no problems", async () => {
  addPanel(GUILD);
  await postPanel();
  expect(await check()).toEqual([]);
});

describe("the role that answers tickets", () => {
  test("isn't chosen yet, was deleted, and is there again", async () => {
    settings().staff_role_id = null;
    expect(await check()).toEqual(["no_staff_role"]);
    settings().staff_role_id = `${GUILD}99`;
    expect(await check()).toEqual(["staff_role_gone"]);
    settings().staff_role_id = ids.managerRole;
    expect(await check()).toEqual([]);
  });
});

describe("where the ticket channels go", () => {
  test("isn't chosen yet, or was deleted", async () => {
    settings().category_id = null;
    expect(await check()).toEqual(["no_discord_category"]);
    // A channel that isn't a category can't hold tickets either.
    settings().category_id = ids.general;
    expect(await check()).toEqual(["discord_category_gone"]);
  });

  test("is checked for each ticket category with a place of its own", async () => {
    category("bug").discord_category_id = `${GUILD}98`;
    expect(await check()).toEqual([`discord_category_gone ${categoryIdIn(GUILD, "bug")}`]);
    // One nobody can pick needs no place.
    category("bug").enabled = false;
    expect(await check()).toEqual([]);
  });

  test("doesn't matter for the server when every category has its own", async () => {
    settings().category_id = null;
    category("bug").discord_category_id = ids.category;
    category("question").discord_category_id = ids.category;
    expect(await check()).toEqual([]);
  });

  test("is full", async () => {
    for (let n = 0; n < 50; n++) {
      bot.gateway("CHANNEL_CREATE", { id: `${GUILD}${100 + n}`, guild_id: GUILD, type: ChannelType.GuildText, name: "ticket", position: 0, permission_overwrites: [], parent_id: ids.category });
    }
    expect(await check()).toEqual(["discord_category_full"]);
  });

  test("isn't open to the bot, and says which permissions are missing", async () => {
    takeFromBot(GUILD, PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles);
    expect(await check()).toEqual(["missing_permission"]);
    expect(rowsOf("discord_server_problems")[0]?.detail).toContain("Manage Channels and Manage Roles");
  });
});

describe("a panel in Discord", () => {
  test("that somebody deleted there", async () => {
    addPanel(GUILD);
    await postPanel();
    postsIn(ids.general).length = 0;
    expect(await check()).toEqual([`panel_gone ${PANEL}`]);
  });

  test("whose channel was deleted", async () => {
    addPanel(GUILD, { channel_id: `${GUILD}97`, message_ids: ["63000000000000001"] });
    const usual = bot.discordAnswers.with;
    bot.discordAnswers.with = (method, path) => (path === `/channels/${GUILD}97` ? refusal(404, 10003) : (usual?.(method, path) ?? null));
    expect(await check()).toEqual([`panel_gone ${PANEL}`]);
  });

  test("without a category that people can pick", async () => {
    addPanel(GUILD);
    await postPanel();
    category("bug").enabled = false;
    category("question").archived_at = "2027-01-01T00:00:00Z";
    expect(await check()).toEqual([`panel_empty ${PANEL}`]);
  });

  test("that was never posted needs nothing", async () => {
    addPanel(GUILD, { category_ids: [] });
    expect(await check()).toEqual([]);
  });

  test("isn't called gone when Discord doesn't answer", async () => {
    addPanel(GUILD);
    await postPanel();
    bot.discordAnswers.with = () => new Response("", { status: 500 });
    expect(check()).rejects.toThrow();
    expect(problemsIn(GUILD)).toEqual([]);
  });
});

describe("where nobody can open a ticket, nothing is wrong", () => {
  test("after tickets were switched off", async () => {
    settings().staff_role_id = null;
    expect(await check()).toEqual(["no_staff_role"]);
    settings().enabled = false;
    expect(await check()).toEqual([]);
  });

  test("in a server that has ended", async () => {
    settings().staff_role_id = null;
    await check();
    rowsOf("discord_servers")[0]!.has_plan = false;
    expect(await check()).toEqual([]);
  });
});

test("another server and another feature keep their problems", async () => {
  joinStreamerServer(OTHER_GUILD);
  rowsOf("discord_server_problems").push(
    { guild_id: OTHER_GUILD, feature: "tickets", code: "no_staff_role", subject_id: "" },
    { guild_id: GUILD, feature: "voice", code: "missing_permission", subject_id: "" },
  );
  await check();
  expect(rowsOf("discord_server_problems").map(({ guild_id, feature }) => [guild_id, feature])).toEqual([
    [OTHER_GUILD, "tickets"],
    [GUILD, "voice"],
  ]);
});
