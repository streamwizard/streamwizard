import { expect, test } from "bun:test";
import { MEMBER_DATA, type MemberRow } from "@repo/supabase/queries/discord/member-data";

// Read when the bot's environment is loaded. Nothing here goes anywhere.
Object.assign(process.env, {
  NODE_ENV: "development",
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SECRET_KEY: "test",
  DISCORD_BOT_TOKEN: "test",
  DISCORD_CLIENT_ID: "test",
  NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
});
const { privacyFile, privacyOverview, whatWeKeep } = await import("./overview");

const dataOf = (rows: Record<string, MemberRow[]>) => new Map(MEMBER_DATA.map((data) => [data, rows[data.key] ?? []]));
const SERVER = { id: "1", name: "Café" };

test("a ticket that was handed on still counts once, by what somebody filled in", () => {
  const data = dataOf({ discord_ticket_forms: [{ id: "a" }], discord_ticket_answers: [{ ticket_id: "a" }, { ticket_id: "a" }], discord_ticket_messages: [{}, {}] });
  expect(whatWeKeep(data)).toEqual(["Tickets: 1", "Messages in tickets: 2"]);
});

test("shows the birthday itself, and says it goes too", () => {
  const data = dataOf({ discord_birthday: [{ month: 5, day: 3 }] });
  expect(whatWeKeep(data)).toEqual(["Your birthday: 3 May"]);
  expect(JSON.stringify(privacyOverview({ own: false, counts: false, optedOut: false, data }).toJSON())).toContain("and your birthday if you filled it in");
});

test("the answer fits in Discord with everything in it, and always says who to tell", () => {
  const everything = dataOf(Object.fromEntries(MEMBER_DATA.map(({ key }) => [key, Array.from({ length: 3 }, (_, id) => ({ id, activity_date: "2026-12-01" }))])));
  for (const own of [true, false]) {
    const embed = privacyOverview({ own, counts: true, optedOut: false, data: everything }).toJSON();
    expect(embed.fields!.every(({ value }) => value.length <= 1024)).toBe(true);
    expect(JSON.stringify(embed)).toContain("support@streamwizard.org");
  }
  const optedOut = privacyOverview({ own: false, counts: true, optedOut: true, data: everything }).toJSON();
  expect(optedOut.fields![0]!.value).toContain("You said you don't want that");
});

test("the file has what we keep and what it leaves out, and nothing that is empty", () => {
  const file = privacyFile(SERVER, "7", dataOf({ discord_roles_given: [{ role_id: "9" }] }), new Date("2026-12-29T12:00:00Z"));
  expect(JSON.parse(file!.toString())).toEqual({
    about_this_file: { server: "Café", server_id: "1", your_discord_id: "7", made_at: "2026-12-29T12:00:00.000Z", not_in_this_file: expect.stringContaining("workflow") },
    discord_roles_given: [{ role_id: "9" }],
  });
  expect(privacyFile(SERVER, "7", dataOf({ discord_ticket_messages: [{ content: "x".repeat(9 * 1024 * 1024) }] }))).toBeNull();
});
