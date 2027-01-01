import { beforeEach, describe, expect, test } from "bun:test";
import { birthdayButtonCustomId } from "@repo/discord-message";
import * as bot from "@/test/fake-bot";
import { rowsOf, type Row } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";

// In the real bot: what somebody can do with their own birthday.

await bot.startBot();
const { dropServerCaches } = await import("@/modules/servers/sync-server");
const { MEMBER_ID, OTHER_ID } = bot;
const SERVER = "90000000000000071";
const ELSEWHERE = "90000000000000072";
const ON = { birthdays_enabled: true, birthday_time_zone: "UTC", birthday_list: false };

type Sent = { type?: number; data?: { content?: string; custom_id?: string; flags?: number; components?: unknown[] }; content?: string; components?: { components: { custom_id: string }[] }[]; allowed_mentions?: object };
const last = (): Sent => bot.sent.at(-1)!.body as Sent;
const content = () => last().content ?? last().data?.content;
const birthdays = () => rowsOf("discord_birthdays");
const birthday = (discord_user_id: string, month: number, day: number, patch: Row = {}): Row => ({ guild_id: SERVER, discord_user_id, month, day, listed: true, celebrated_year: null, ...patch });

async function birthdayCommand(subcommand: string, guildId = SERVER): Promise<void> {
  bot.forgetTraces();
  bot.useCommand(guildId, "birthday", [{ name: subcommand, type: 1, options: [] }]);
  await bot.settle();
}
async function fillIn(month: string, day: string, customId = "birthday:form"): Promise<void> {
  bot.forgetTraces();
  bot.submitForm(SERVER, customId, [
    { type: 18, id: 1, component: { type: 3, id: 2, custom_id: "month", values: [month] } },
    { type: 18, id: 3, component: { type: 4, id: 4, custom_id: "day", value: day } },
    { type: 10, id: 5 },
  ]);
  await bot.settle();
}
function setUp(switches: Row = {}, row: Row = {}): void {
  rowsOf("discord_servers").length = 0;
  rowsOf("discord_server_settings").length = 0;
  for (const id of [SERVER, ELSEWHERE]) {
    linkServer(id, row, { ...ON, ...switches });
    dropServerCaches(id);
  }
}

beforeEach(() => {
  bot.resetBot();
  for (const id of [SERVER, ELSEWHERE]) bot.inServer(id);
  setUp();
});

describe("filling it in", () => {
  test("the command and the button open the same form, which says who can see it", async () => {
    await birthdayCommand("set");
    const form = last();
    expect(form).toMatchObject({ type: 9, data: { custom_id: "birthday:form" } });
    expect(JSON.stringify(form)).toContain("Everybody in this server can see it on your birthday. We don't ask for the year.");
    expect(JSON.stringify(form)).not.toContain("birthday next");

    bot.forgetTraces();
    bot.pressButton(SERVER, birthdayButtonCustomId("b1"));
    await bot.settle();
    expect(last()).toEqual(form);
  });

  test("the form has what they filled in before, and says it when there is a list", async () => {
    setUp({ birthday_list: true });
    birthdays().push(birthday(MEMBER_ID, 5, 3));
    await birthdayCommand("set");
    expect(last().data!.custom_id).toBe("birthday:form:list");
    const form = JSON.stringify(last());
    expect(form).toContain('"label":"May","value":"5","default":true');
    expect(form).toContain('"value":"3"');
    expect(form).toContain("everybody can also see whose birthday comes next");
  });

  test("is saved for this server only, and for whoever sends it", async () => {
    birthdays().push(birthday(MEMBER_ID, 1, 1, { guild_id: ELSEWHERE }));
    await fillIn("5", "3rd");
    expect(birthdays().filter(({ guild_id }) => guild_id === SERVER)).toMatchObject([{ discord_user_id: MEMBER_ID, month: 5, day: 3, listed: false }]);
    expect(birthdays()).toHaveLength(2);
    expect(content()).toBe("Saved: 3 May. Changed your mind? Use `/birthday remove`.");
    await fillIn("2", "29", "birthday:form:list");
    expect(birthdays().filter(({ guild_id }) => guild_id === SERVER)).toMatchObject([{ month: 2, day: 29, listed: true }]);
  });

  test("a day that month doesn't have saves nothing and offers the form again", async () => {
    await fillIn("4", "31");
    expect(content()).toBe("That isn't a day in April. Type a number from 1 to 30.");
    expect(birthdays()).toEqual([]);
    const again = last().components![0]!.components[0]!.custom_id;
    bot.forgetTraces();
    bot.pressButton(SERVER, again);
    await bot.settle();
    expect(last()).toMatchObject({ type: 9 });
  });
});

describe("/birthday", () => {
  test("show and remove are about your own, here", async () => {
    birthdays().push(birthday(MEMBER_ID, 5, 3), birthday(OTHER_ID, 6, 4), birthday(MEMBER_ID, 5, 3, { guild_id: ELSEWHERE }));
    await birthdayCommand("show");
    expect(content()).toBe("Your birthday here is 3 May.");
    await birthdayCommand("remove");
    expect(content()).toStartWith("Done.");
    expect(birthdays()).toMatchObject([{ discord_user_id: OTHER_ID }, { guild_id: ELSEWHERE }]);
    await birthdayCommand("remove");
    expect(content()).toStartWith("There is nothing to remove");
    await birthdayCommand("show");
    expect(content()).toContain("Add it with `/birthday set`");
  });

  test("only you see every answer", async () => {
    for (const subcommand of ["show", "remove", "next"]) {
      await birthdayCommand(subcommand);
      expect(bot.sent[0]!.body).toMatchObject({ data: { flags: 64 } });
    }
  });

  test("next is off until the streamer switches it on", async () => {
    birthdays().push(birthday(OTHER_ID, 5, 3));
    await birthdayCommand("next");
    expect(content()).toBe("This server doesn't show the next birthdays.");
  });

  test("next leaves out who left and who was never told about the list, and pings nobody", async () => {
    setUp({ birthday_list: true });
    bot.servers.get(SERVER)!.members.set("70000000000000009", []);
    birthdays().push(birthday(OTHER_ID, 5, 3), birthday("79999999999999999", 6, 1), birthday(MEMBER_ID, 7, 1, { listed: false }));
    await birthdayCommand("next");
    // The fake database doesn't know the two halves of the year, so it gives them twice.
    const [title, ...lines] = content()!.split("\n");
    expect(title).toBe("The next birthdays:");
    expect([...new Set(lines)]).toEqual([expect.stringMatching(/^• \*\*.+\*\*: user-3$/)]);
    expect(last().allowed_mentions).toEqual({ parse: [] });
    await birthdayCommand("show");
    expect(content()).toContain("You aren't in the list");
  });

  test("still lets you remove yours without a plan or with birthdays off, and takes nothing new", async () => {
    for (const [switches, row] of [
      [{ birthdays_enabled: false }, {}],
      [{}, { has_plan: false }],
    ] as const) {
      setUp(switches, row);
      await birthdayCommand("set");
      expect(last().type).not.toBe(9);
      await fillIn("5", "3");
      expect(birthdays()).toEqual([]);
    }
  });
});
