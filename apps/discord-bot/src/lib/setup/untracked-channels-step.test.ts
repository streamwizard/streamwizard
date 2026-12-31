import { beforeEach, expect, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";

// The step of /setup about untracked channels. The real bot, with Discord and the database in memory.

await bot.startBot();

const SERVER = bot.OWN_SERVER;
const ignored = () => rowsOf("discord_activity_ignored_channels");
const channelIds = (count: number) => Array.from({ length: count }, (_, index) => `51${String(index).padStart(16, "0")}`);

type Component = { custom_id: string; default_values?: { id: string }[] };
type Step = { data: { embeds?: { title: string; description: string }[]; components?: { components: Component[] }[] } };

/** Presses a button of the wizard as somebody who may run it, and gives back the step they see. */
async function press(customId: string): Promise<Step["data"]> {
  bot.forgetTraces();
  bot.pressButton(SERVER, customId, { member: { ...bot.memberPayload(SERVER, bot.OWNER_ID), permissions: "8" } });
  await bot.settle();
  return (bot.sent.at(-1)!.body as Step).data;
}
const componentsOf = (step: Step["data"]) => (step.components ?? []).flatMap(({ components }) => components);

beforeEach(() => {
  bot.resetBot();
  bot.inServer(SERVER);
});

test("up to 25 untracked channels are in the menu", async () => {
  ignored().push(...channelIds(25).map((channel_id) => ({ guild_id: SERVER, channel_id })));
  const [menu, next] = componentsOf(await press("setup:activity-enable"));
  expect(menu?.custom_id).toBe("setup:activity-ignored-channels");
  expect(menu?.default_values?.map(({ id }) => id)).toEqual(channelIds(25));
  expect(next?.custom_id).toBe("setup:activity-ignored-skip");
});

test("with more than fit in the menu there is only Continue, and all of them stay", async () => {
  ignored().push(...channelIds(26).map((channel_id) => ({ guild_id: SERVER, channel_id })));
  const step = await press("setup:activity-enable");
  expect(bot.reported).toEqual([]);
  expect(componentsOf(step).map(({ custom_id }) => custom_id)).toEqual(["setup:activity-ignored-skip"]);
  expect(step.embeds?.[0]?.description).toContain("26 channels and categories");

  expect((await press("setup:activity-ignored-skip")).embeds?.[0]?.title).toContain("Support Tickets");
  expect(ignored().map(({ channel_id }) => channel_id)).toEqual(channelIds(26));
});

test("the summary at the end fits in a message with the longest list web-admin saves", async () => {
  ignored().push(...channelIds(500).map((channel_id) => ({ guild_id: SERVER, channel_id })));
  const step = await press("setup:tickets-no");
  expect(bot.reported).toEqual([]);
  expect(step.embeds?.[0]?.title).toContain("Setup Complete");
  expect(step.embeds?.[0]?.description).toContain("**Untracked channels:** 500 channels and categories");
});
