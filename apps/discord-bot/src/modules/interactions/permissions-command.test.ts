import { beforeEach, describe, expect, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { rowsOf, writes } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";

// /permissions, used by the server owner. The real bot, with Discord and the database in memory.

await bot.startBot();
const { invalidateGuildPermissionCache } = await import("@/lib/permissions");
const { dropServerCaches } = await import("@/modules/servers/sync-server");

const SERVER = "90000000000000071";
const { memberRole } = bot.idsIn(SERVER);
const FROM_MESSAGE = "Create ticket from message";

/** Runs /permissions as the owner, and gives back the whole answer as text. */
async function permissions(subcommand: "set" | "remove" | "view", command: string): Promise<string> {
  const role = subcommand === "view" ? [] : [{ name: "role", type: 8, value: memberRole }];
  const options = [{ name: subcommand, type: 1, options: [{ name: "command", type: 3, value: command }, ...role] }];
  const resolved = { roles: { [memberRole]: bot.rolePayload(memberRole, 0n) } };
  bot.forgetTraces();
  bot.useCommand(SERVER, "permissions", options, {
    member: { ...bot.memberPayload(SERVER, bot.OWNER_ID), permissions: "8" },
    data: { id: "1", name: "permissions", type: 1, options, resolved },
  });
  await bot.settle();
  return JSON.stringify(bot.sent[0]?.body);
}

const saved = () => rowsOf("discord_command_permissions").map(({ command_name, role_id }) => [command_name, role_id]);

beforeEach(() => {
  bot.resetBot();
  linkServer(SERVER);
  rowsOf("discord_ticket_settings").push({ guild_id: SERVER, enabled: true });
  bot.inServer(SERVER);
  dropServerCaches(SERVER);
  invalidateGuildPermissionCache(SERVER);
});

describe("a right-click entry, whose name has capitals", () => {
  test.each([FROM_MESSAGE, "Create ticket for user", "Pin in ticket"])("%s can be limited, looked up and opened again", async (name) => {
    expect(await permissions("set", name)).toContain("can now use");
    expect(saved()).toEqual([[name, memberRole]]);
    expect(await permissions("view", name)).toContain(`is restricted to: <@&${memberRole}>`);
    expect(await permissions("remove", name)).toContain("Removed");
    expect(saved()).toEqual([]);
  });

  test("the limit counts right away", async () => {
    const use = async () => {
      bot.forgetTraces();
      bot.useMessageMenu(SERVER, FROM_MESSAGE);
      await bot.settle();
      return bot.answers()[0];
    };
    const refused = "You don't have permission to use this.";
    expect(await use()).not.toBe(refused);
    await permissions("set", FROM_MESSAGE);
    expect(await use()).toBe(refused);
  });

  test("is suggested while somebody types", async () => {
    bot.typeCommand(SERVER, "permissions", "command", "create");
    await bot.settle();
    const { data } = bot.sent[0]!.body as { data: { choices: { value: string }[] } };
    expect(data.choices.map(({ value }) => value).sort()).toEqual(["Create ticket for user", FROM_MESSAGE]);
  });
});

test("a slash command is found in capitals too", async () => {
  await permissions("set", "PING");
  expect(saved()).toEqual([["ping", memberRole]]);
});

test.each(["set", "remove", "view"] as const)("%s with a name the bot doesn't have says so and saves nothing", async (subcommand) => {
  expect(await permissions(subcommand, "no-such-command")).toContain("Unknown command `/no-such-command`.");
  expect(writes).toEqual([]);
});
