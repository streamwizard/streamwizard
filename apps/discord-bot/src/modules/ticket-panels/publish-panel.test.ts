import { beforeEach, describe, expect, test } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import { SERVER_TICKET_PANEL } from "@repo/supabase/queries/tickets/server-defaults";
import * as bot from "@/test/fake-bot";
import { outage, rowsOf } from "@/test/fake-database";
import { fault, messageAnswers, postsIn, refusal } from "@/test/fake-messages";
import { addPanel, categoryIdIn, controls, joinStreamerServer, panelIdIn, problemsIn, resetPanelTest, takeFromBot } from "./test-support";

const client = await bot.startBot();
const { publishPanel, removePanel } = await import("./publish-panel");

const GUILD = "90000000000000002";
const OTHER_GUILD = "90000000000000003";
const { general, ticket: second } = bot.idsIn(GUILD);

const input = (panelId = panelIdIn(GUILD)) => ({ guild: client.guilds.cache.get(GUILD)!, panelId });
const publish = (channelId = general) => publishPanel({ ...input(), channelId, userId: `owner-of-${GUILD}` });
const category = (slug: "bug" | "question") => rowsOf("discord_ticket_categories").find(({ id }) => id === categoryIdIn(GUILD, slug))!;
const settings = () => rowsOf("discord_ticket_settings").find(({ guild_id }) => guild_id === GUILD)!;

beforeEach(() => {
  resetPanelTest();
  joinStreamerServer(GUILD);
});

describe("publishing a panel", () => {
  test("posts it with a button per category, and remembers where it is", async () => {
    const panel = addPanel(GUILD);
    const result = await publish();

    const ids = postsIn(general).map(({ id }) => id);
    expect(ids).toHaveLength(1);
    expect(controls(postsIn(general)[0])).toEqual([`ticket-panel:${panel.id}:bug`, `ticket-panel:${panel.id}:question`]);
    expect(result).toEqual({ ok: true, channelId: general, messageIds: ids });
    expect(panel).toMatchObject({ channel_id: general, message_ids: ids });
  });

  test("says nothing about StreamWizard", async () => {
    addPanel(GUILD);
    await publish();
    expect(JSON.stringify(postsIn(general)[0]!.body)).not.toMatch(/streamwizard/i);
  });

  test("offers only its own categories, and one of them needs no choice", async () => {
    const panel = addPanel(GUILD, { category_ids: [categoryIdIn(GUILD, "question"), "a-deleted-category"] });
    await publish();
    expect(controls(postsIn(general)[0])).toEqual([`ticket-panel:${panel.id}`]);
  });

  test("again takes a category away that was switched off since, in a new message", async () => {
    const panel = addPanel(GUILD, { panel: { ...SERVER_TICKET_PANEL, layout: "menu" } });
    await publish();
    const [before] = postsIn(general);
    expect(controls(before)).toEqual([`ticket-panel:${panel.id}`]);
    category("bug").enabled = false;
    await publish();
    expect(postsIn(general)).toHaveLength(1);
    expect(postsIn(general)[0]!.id).not.toBe(before!.id);
    expect(panel).toMatchObject({ message_ids: [postsIn(general)[0]!.id] });
    expect(JSON.stringify(postsIn(general)[0]!.body)).not.toContain('"value":"bug"');
  });

  test("in another channel takes the old one away", async () => {
    const panel = addPanel(GUILD);
    await publish();
    await publish(second);
    expect(postsIn(general)).toEqual([]);
    expect(panel).toMatchObject({ channel_id: second, message_ids: postsIn(second).map(({ id }) => id) });
  });

  test("clears what was wrong with this panel, and leaves the rest", async () => {
    addPanel(GUILD);
    for (const [code, subject_id] of [["panel_gone", panelIdIn(GUILD)], ["no_staff_role", ""]]) {
      rowsOf("discord_server_problems").push({ guild_id: GUILD, feature: "tickets", code, subject_id });
    }
    await publish();
    expect(problemsIn(GUILD)).toEqual(["no_staff_role"]);
  });

  test("twice at once posts it once", async () => {
    addPanel(GUILD);
    const results = await Promise.all([publish(), publish()]);
    expect(results.map((result) => (result.ok ? "ok" : result.code)).sort()).toEqual(["busy", "ok"]);
    expect(postsIn(general)).toHaveLength(1);
  });

  test("takes it back when the panel was deleted in the meantime", async () => {
    addPanel(GUILD);
    messageAnswers.with = (method) => {
      if (method === "POST") rowsOf("discord_ticket_panels").length = 0;
      return null;
    };
    expect(await publish()).toMatchObject({ ok: false, code: "not_found" });
    expect(postsIn(general)).toEqual([]);
  });
});

describe("a panel isn't published", () => {
  async function refused(code: string, says: string, channelId?: string) {
    const result = await publish(channelId);
    expect(result).toMatchObject({ ok: false, code });
    expect(result.ok ? "" : result.error).toContain(says);
    expect(bot.sent).toEqual([]);
  }

  test("when it is of another server", async () => {
    addPanel(GUILD, { guild_id: OTHER_GUILD });
    await refused("not_found", "deleted");
  });

  test("while tickets are off", async () => {
    addPanel(GUILD);
    settings().enabled = false;
    await refused("other", "Switch them on");
  });

  test("before somebody can answer the tickets", async () => {
    addPanel(GUILD);
    settings().staff_role_id = null;
    await refused("other", "role");
  });

  test("without a subject that people can pick", async () => {
    addPanel(GUILD, { category_ids: ["a-deleted-category"] });
    await refused("design", "Choose a subject");
  });

  test("when its design can't be read", async () => {
    addPanel(GUILD, { panel: { layout: "circle" } });
    await refused("design", "Save it again");
  });

  test("in a channel of another server, or where the bot can't post", async () => {
    addPanel(GUILD);
    joinStreamerServer(OTHER_GUILD);
    await refused("channel", "gone", bot.idsIn(OTHER_GUILD).general);
    takeFromBot(GUILD, PermissionFlagsBits.SendMessages);
    await refused("channel", "Send Messages");
  });
});

describe("when Discord doesn't take a panel", () => {
  test("a refusal says what to do, and nothing is remembered", async () => {
    const panel = addPanel(GUILD);
    messageAnswers.with = () => refusal(403, 50013);
    expect(await publish()).toMatchObject({ ok: false, code: "channel" });
    expect(panel).toMatchObject({ channel_id: null, message_ids: [] });
    expect(bot.reported).toEqual([]);
  });

  test("a fault of Discord is reported and isn't the channel's fault", async () => {
    addPanel(GUILD);
    messageAnswers.with = () => fault();
    expect(await publish()).toMatchObject({ ok: false, code: "other" });
    expect(bot.reported).toHaveLength(1);
  });
});

describe("taking a panel away", () => {
  test("deletes it in Discord and keeps the panel itself", async () => {
    const panel = addPanel(GUILD);
    await publish();
    expect(await removePanel(input())).toEqual({ ok: true });
    expect(postsIn(general)).toEqual([]);
    expect(panel).toMatchObject({ channel_id: null, message_ids: [] });
    expect(rowsOf("discord_ticket_panels")).toHaveLength(1);
  });

  test("works when somebody already deleted the message, or the panel was never posted", async () => {
    const panel = addPanel(GUILD, { channel_id: general, message_ids: ["63000000000000001"] });
    expect(await removePanel(input())).toEqual({ ok: true });
    expect(panel).toMatchObject({ channel_id: null });
    expect(await removePanel(input())).toEqual({ ok: true });
    expect(await removePanel(input("0b6f7b0e-6a2e-4a53-9d0e-0000000000ff"))).toEqual({ ok: true });
  });

  test("keeps where it is when Discord refuses, so it can be tried again", async () => {
    const panel = addPanel(GUILD);
    await publish();
    const saved = { ...panel };
    messageAnswers.with = () => refusal(403, 50001);
    expect(await removePanel(input())).toMatchObject({ ok: false, code: "channel" });
    messageAnswers.with = () => fault();
    expect(await removePanel(input())).toMatchObject({ ok: false, code: "other" });
    expect(panel).toMatchObject({ channel_id: saved.channel_id, message_ids: saved.message_ids });
  });

  test("throws when the database is away, instead of saying it is done", async () => {
    addPanel(GUILD);
    outage.of = (name) => name === "discord_ticket_panels";
    expect(removePanel(input())).rejects.toThrow();
  });
});
