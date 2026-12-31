import { beforeEach, describe, expect, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { outage, rowsOf } from "@/test/fake-database";

// What /link and /clips say about the linked account. The real bot, with Discord and the database in memory.

await bot.startBot();

const NOT_LINKED = "Your Discord account is not connected to StreamWizard yet.";
const FAILED = "Something went wrong running that command.";
const COMMANDS = [
  { command: "/link", use: () => bot.useCommand(bot.OWN_SERVER, "link"), linked: "Already linked as **koala**." },
  { command: "/link in a direct message", use: () => bot.useCommand(null, "link"), linked: "Already linked as **koala**." },
  { command: "/clips", use: () => bot.useCommand(bot.OWN_SERVER, "clips", [{ name: "latest", type: 1, options: [] }]), linked: "No clips found for your account yet." },
];

async function answersTo(use: () => void): Promise<string[]> {
  use();
  await bot.settle();
  return bot.answers();
}

beforeEach(() => {
  bot.resetBot();
  bot.inServer(bot.OWN_SERVER);
});

describe.each(COMMANDS)("$command", ({ use, linked }) => {
  test("knows a linked member", async () => {
    rowsOf("integrations_discord").push({ user_id: "account-1", discord_user_id: bot.MEMBER_ID, discord_username: "koala" });
    expect(await answersTo(use)).toEqual([linked]);
  });

  test("offers to link to who isn't", async () => {
    expect(await answersTo(use)).toEqual([NOT_LINKED]);
  });

  test("never says somebody isn't linked when the database doesn't answer", async () => {
    rowsOf("integrations_discord").push({ user_id: "account-1", discord_user_id: bot.MEMBER_ID, discord_username: "koala" });
    outage.of = (name) => name === "integrations_discord";
    expect(await answersTo(use)).toEqual([FAILED]);
    expect(bot.reported.map(({ area }) => area)).toEqual(["discord-bot commands: execute"]);
  });
});
