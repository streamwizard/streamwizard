import { describe, expect, it } from "bun:test";
import { functionBody, replayMigrations } from "../../lib/replay-migrations";
import { DISCORD_EXPORT_TABLES } from "../users/data-export-discord-tables";
import { fakeClient } from "../users/data-export-test-client";
import { MEMBER_DATA, NOT_MEMBER_DATA, readMemberData, type MemberData } from "./member-data";

const tables = replayMigrations();
const specOf = ({ key }: MemberData) => DISCORD_EXPORT_TABLES.find((spec) => spec.key === key)!;
const tableOf = (data: MemberData) => specOf(data).table;
const client = (rows: Parameters<typeof fakeClient>[0]) => {
  const fake = fakeClient(rows);
  return { ...fake, client: fake.client as unknown as Parameters<typeof readMemberData>[0] };
};

/** A column with somebody's Discord id. An account's own id is a uuid. */
const holdsMember = (column: string, type: string) => type === "text" && /^(user_id|(\w+_)?discord_(user_)?id)$/.test(column);

describe("the list of what we keep about a member", () => {
  it("has every table with a member's id", () => {
    const listed = new Set([...MEMBER_DATA.map(tableOf), ...Object.keys(NOT_MEMBER_DATA)]);
    const missing = [...tables].filter(([name, columns]) => !listed.has(name) && [...columns].some(([column, type]) => holdsMember(column, type)));
    // A table listed here goes in MEMBER_DATA, so /privacy shows it and says
    // what happens to it, or in NOT_MEMBER_DATA with the reason.
    expect(missing.map(([name]) => name).sort()).toEqual([]);
  });

  it("has everything the export of an account finds by a Discord id", () => {
    const exported = DISCORD_EXPORT_TABLES.filter(({ owner }) => owner === "discord").map(({ key }) => key);
    expect(MEMBER_DATA.map(({ key }) => key).sort()).toEqual(exported.sort());
    expect(Object.keys(NOT_MEMBER_DATA).filter((name) => !tables.has(name))).toEqual([]);
  });

  it.each([
    ["/privacy delete", "onDelete", "delete_discord_member_activity"],
    ["somebody who left while the bot was away", "onLeave", "forget_departed_discord_members"],
  ] as const)("says what goes with %s, and the database does the same", (_what, when, name) => {
    const promised = MEMBER_DATA.filter((data) => data[when] === "deleted").map(tableOf);
    const deleted = [...functionBody(name).matchAll(/DELETE FROM public\.(\w+)/g)].map(([, table]) => table!);
    expect(promised.sort()).toEqual(deleted.sort());
  });

  it("knows which server each row is of", () => {
    for (const data of MEMBER_DATA) {
      const column = data.server === "ticket" ? "ticket_id" : data.server === "every" ? specOf(data).column : "guild_id";
      expect({ key: data.key, column: tables.get(tableOf(data))!.has(column) }).toEqual({ key: data.key, column: true });
    }
  });

  it("names nobody else", () => {
    const people = /(user_ids?|discord_id|_by|_by_name|_by_username)$/;
    const named = MEMBER_DATA.flatMap((data) => {
      const spec = specOf(data);
      const columns = spec.columns?.split(",").map((column) => column.trim()) ?? [...tables.get(spec.table)!.keys()];
      const own = [spec.column, "twitch_user_id", ...(data.without ?? [])];
      return columns.filter((column) => people.test(column) && !own.includes(column)).map((column) => `${data.key}.${column}`);
    });
    expect(named).toEqual([]);
  });
});

describe("reading it", () => {
  it("asks for one member in one server, and through the ticket where a row has no server", async () => {
    const { client: db, reads } = client({});
    await readMemberData(db, "guild", "member");
    expect(new Set(reads.map(({ owner }) => owner[1]))).toEqual(new Set(["member"]));
    const serverOf = (table: string) => reads.find((read) => read.table === table)!.only.at(-1);
    expect(serverOf("discord_daily_activity")).toEqual(["guild_id", "eq", "guild"]);
    expect(serverOf("discord_ticket_messages")).toEqual(["discord_tickets.guild_id", "eq", "guild"]);
    expect(serverOf("discord_viewer_links")).toBeUndefined();
    expect(reads.find(({ table }) => table === "discord_ticket_members")!.columns).toContain("discord_tickets!discord_ticket_members_ticket_id_fkey!inner()");
  });

  it("leaves out who else was in it", async () => {
    const { client: db } = client({ discord_tickets: [{ id: "1", subject: "Help", claimed_by_name: "Mod", closed_by_name: "Mod" }] });
    const found = await readMemberData(db, "guild", "member");
    expect(found.get(MEMBER_DATA.find(({ key }) => key === "discord_tickets")!)).toEqual([{ id: "1", subject: "Help" }]);
  });
});
