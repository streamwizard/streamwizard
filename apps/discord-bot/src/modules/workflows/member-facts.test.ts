import { beforeEach, describe, expect, test } from "bun:test";
import type { APIGuildMember, Guild, GuildMember } from "discord.js";
import * as bot from "@/test/fake-bot";
import type { Row } from "@/test/fake-database";
import { addServer } from "./test-support";

const client = await bot.startBot();
const { knownMember, sentMember } = await import("./member-facts");

/** From the id of MEMBER_ID. */
const MADE_AT = new Date(Number((BigInt(bot.MEMBER_ID) >> 22n) + 1420070400000n)).toISOString();
const JOINED_AT = "2026-01-01T00:00:00.000Z";

let guild: Guild;
let role: string;
beforeEach(() => {
  bot.resetBot();
  const server = addServer();
  guild = client.guilds.cache.get(server)!;
  role = bot.idsIn(server).memberRole;
});

const sent = (patch: Row = {}) => sentMember(guild, bot.memberPayload(guild.id, bot.MEMBER_ID, { roles: [role], ...patch }) as unknown as APIGuildMember);

describe("a member as Discord sends them", () => {
  test("has roles with their names, both dates and whether they boost", () => {
    expect(sent({ nick: "Mem", premium_since: "2026-05-01T00:00:00.000Z" })).toEqual({
      id: bot.MEMBER_ID,
      name: "Mem",
      roles: [{ id: role, name: "role-12" }],
      joinedAt: JOINED_AT,
      accountCreatedAt: MADE_AT,
      isBoosting: true,
    });
    expect(sent({ premium_since: null }).isBoosting).toBe(false);
  });

  test("without roles has an empty list, and the role everybody has or a deleted one isn't in it", () => {
    expect(sent({ roles: [] }).roles).toEqual([]);
    expect(sent({ roles: [guild.id, "90000000000000009"] }).roles).toEqual([]);
  });

  test("what Discord didn't say is left out, not made up", () => {
    const half = sent({ joined_at: null });
    expect("joinedAt" in half).toBe(false);
    expect("isBoosting" in half).toBe(false);
  });
});

describe("a member as the bot keeps them", () => {
  const fetched = async (roles: string[]): Promise<GuildMember> => {
    bot.servers.get(guild.id)!.members.set(bot.MEMBER_ID, roles);
    guild.members.cache.delete(bot.MEMBER_ID);
    return guild.members.fetch(bot.MEMBER_ID);
  };

  test("has the same facts", async () => {
    expect(knownMember(await fetched([role]))).toEqual({
      id: bot.MEMBER_ID,
      name: "user-2",
      roles: [{ id: role, name: "role-12" }],
      joinedAt: JOINED_AT,
      accountCreatedAt: MADE_AT,
      isBoosting: false,
    });
    expect(knownMember(await fetched([])).roles).toEqual([]);
  });

  test("one Discord told only half of has no roles list and no boost, instead of an empty one and a no", async () => {
    const member = await fetched([]);
    member.joinedTimestamp = null;
    expect(member.partial as boolean).toBe(true);
    expect(knownMember(member)).toEqual({ id: bot.MEMBER_ID, name: "user-2", accountCreatedAt: MADE_AT });
  });
});
