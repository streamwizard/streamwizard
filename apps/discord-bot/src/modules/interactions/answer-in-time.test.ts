import { beforeEach, expect, test } from "bun:test";
import { ComponentType } from "discord.js";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { fillServer } from "@/test/fill-server";

// Discord waits three seconds for the first answer, and a post in a channel can
// take longer. So whoever posts in a channel answers first. The real bot, with
// Discord and the database in memory.

await bot.startBot();
const { dropServerCaches } = await import("@/modules/servers/sync-server");

const SERVER = bot.OWN_SERVER;
const { general } = bot.idsIn(SERVER);
const ADMIN = () => ({ member: { ...bot.memberPayload(SERVER, bot.OWNER_ID), permissions: "8" } });

/** What went to Discord, in order, without the ids. */
const steps = () =>
  bot.sent.map(({ method, path }) => {
    if (path.startsWith("/interactions/")) return "answer";
    if (path.startsWith("/webhooks/")) return method === "PATCH" ? "change the answer" : "another answer";
    return `${method} ${path.replace(general, "<channel>")}`;
  });
const lastBody = () => bot.sent.at(-1)!.body as { content?: string; embeds?: { title: string }[] };

beforeEach(() => {
  bot.resetBot();
  bot.inServer(SERVER);
  fillServer(SERVER);
  dropServerCaches(SERVER);
  Object.assign(rowsOf("discord_ticket_settings")[0]!, { panel_channel_id: null, panel_message_id: null, panel_message_ids: [] });
});

/** Picks the channel for the ticket panel, the last step of /setup. */
async function pickPanelChannel(): Promise<void> {
  const channel = { id: general, type: 0, name: "general", permissions: "0" };
  const data = { custom_id: "setup:ticket-panel-channel", component_type: ComponentType.ChannelSelect, values: [general], resolved: { channels: { [general]: channel } } };
  bot.pressButton(SERVER, "", { ...ADMIN(), data });
  await bot.settle();
}

test("the last step of /setup answers, posts the panel and then shows the summary", async () => {
  await pickPanelChannel();
  expect(steps()).toEqual(["answer", "POST /channels/<channel>/messages", "change the answer"]);
  expect(lastBody().embeds?.[0]?.title).toContain("Setup Complete");
  expect(rowsOf("discord_ticket_settings")[0]).toMatchObject({ panel_channel_id: general, enabled: true });
});

test("the last step of /setup says so when the panel can't be posted", async () => {
  bot.discordAnswers.with = (method, path) => (method === "POST" && path === `/channels/${general}/messages` ? Response.json({ code: 50013, message: "Missing Permissions" }, { status: 403 }) : null);
  await pickPanelChannel();
  expect(steps()).toEqual(["answer", "POST /channels/<channel>/messages", "another answer"]);
  expect(lastBody().content).toBe("Something went wrong. Try again in a moment.");
});

test("/test-welcome answers, posts the message and then says where", async () => {
  bot.useCommand(SERVER, "test-welcome", [], ADMIN());
  await bot.settle();
  expect(steps()).toEqual(["answer", "POST /channels/<channel>/messages", "change the answer"]);
  expect(bot.sent[0]!.body).toMatchObject({ data: { flags: 64 } });
  expect(lastBody().content).toStartWith(`✅ Sent a mock welcome message in <#${general}>.`);
});
