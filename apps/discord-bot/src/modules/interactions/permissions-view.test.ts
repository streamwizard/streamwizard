import { beforeEach, expect, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";

// /permissions view, used by the server owner. The real bot, with Discord and the database in memory.

await bot.startBot();
const { dropServerCaches } = await import("@/modules/servers/sync-server");

const SERVER = "90000000000000072";
const CONTENT_MAX = 2000;
const EMBED_MAX = 4096;
const COMMANDS = ["ping", "rank", "leaderboard", "privacy", "ticket", "clear", "clip", "voice-lock", "voice-limit"];

const roleIds = (count: number) => Array.from({ length: count }, (_, index) => `7${String(index).padStart(17, "0")}`);
const mentions = (count: number) => roleIds(count).map((id) => `<@&${id}>`);
function restrict(command: string, roles: number): void {
  for (const role_id of roleIds(roles)) rowsOf("discord_command_permissions").push({ guild_id: SERVER, command_name: command, role_id });
}

type Answer = { data: { content?: string; flags?: number; embeds?: { description: string }[] } };

/** Runs /permissions view, and gives back all the text of the answer. */
async function view(command?: string): Promise<string> {
  const options = [{ name: "view", type: 1, options: command ? [{ name: "command", type: 3, value: command }] : [] }];
  bot.useCommand(SERVER, "permissions", options, { member: { ...bot.memberPayload(SERVER, bot.OWNER_ID), permissions: "8" } });
  await bot.settle();
  expect(bot.reported).toEqual([]);
  expect(bot.sent).toHaveLength(1);
  const { data } = bot.sent[0]!.body as Answer;
  expect(data.flags).toBe(64);
  return (data.content ?? "") + (data.embeds ?? []).map(({ description }) => description).join("\n");
}

beforeEach(() => {
  bot.resetBot();
  linkServer(SERVER);
  bot.inServer(SERVER);
  dropServerCaches(SERVER);
  // Discord refuses a text that is too long.
  bot.discordAnswers.with = (_method, path) => {
    if (!path.startsWith("/interactions/")) return null;
    const { data } = bot.sent.at(-1)!.body as Answer;
    const fits = (data.content ?? "").length <= CONTENT_MAX && (data.embeds ?? []).every(({ description }) => description.length <= EMBED_MAX);
    return fits ? null : Response.json({ code: 50035, message: "Invalid Form Body" }, { status: 400 });
  };
});

test("shows every restricted command with its roles", async () => {
  for (const command of COMMANDS) restrict(command, 10);
  expect(await view()).toBe(COMMANDS.map((command) => `\`/${command}\` → ${mentions(10).join(", ")}`).join("\n"));
});

test("a list that is too long stops after a whole line and says how many are left", async () => {
  for (const command of COMMANDS) restrict(command, 30);
  const text = await view();
  expect(text.length).toBeLessThanOrEqual(EMBED_MAX);
  const lines = text.split("\n");
  const shown = lines.length - 1;
  expect(shown).toBeGreaterThan(1);
  expect(lines.slice(0, shown)).toEqual(COMMANDS.slice(0, shown).map((command) => `\`/${command}\` → ${mentions(30).join(", ")}`));
  expect(lines.at(-1)).toBe(`and ${COMMANDS.length - shown} more. Use \`/permissions view command:...\` to see one.`);
});

test("one command with a lot of roles leaves room for the others", async () => {
  restrict("ping", 240);
  restrict("rank", 1);
  const [ping, rank] = (await view()).split("\n");
  expect(ping).toMatch(/^`\/ping` → (<@&\d+>, )+<@&\d+> and \d+ more$/);
  expect(rank).toBe(`\`/rank\` → ${mentions(1)[0]}`);
});

test("one command: every role that fits, always whole, and how many are left", async () => {
  restrict("ping", 240);
  const text = await view("ping");
  expect(text.length).toBeLessThanOrEqual(EMBED_MAX);
  const shown = [...text.matchAll(/<@&\d+>/g)].map(([mention]) => mention);
  expect(shown).toEqual(mentions(shown.length));
  expect(text).toBe(`\`/ping\` is restricted to: ${shown.join(", ")} and ${240 - shown.length} more`);
});

test("says so when nothing is restricted", async () => {
  expect(await view("ping")).toBe("`/ping` has no role restrictions — open to everyone.");
  bot.forgetTraces();
  expect(await view()).toBe("No commands are role-restricted in this server.");
});
