import { describe, expect, test } from "bun:test";
import { discordMemberJoined } from "../catalog/discord-triggers";
import { twitchRaid } from "../catalog/twitch";
import { definitionWithTrigger, insertStep } from "../definition/edit";
import { validateDefinition } from "../definition/validate";
import { tryItEvent } from "../messages";
import { applySampleValues, sampleValues } from "../try-it";
import { resolveTemplate } from "../variables/resolve";
import { eventValues, memberValues } from "./member-values";

const now = new Date("2026-12-29T12:00:00.000Z");
const mia = { id: "200000000000000001", name: "Mia" };
const roles = [
  { id: "400000000000000001", name: "VIP" },
  { id: "400000000000000002", name: "Mod" },
];

describe("what a workflow knows about a member", () => {
  test("days are whole days up to now", () => {
    const values = memberValues({ ...mia, joinedAt: "2026-12-28T12:00:01.000Z", accountCreatedAt: "2026-12-19T12:00:00.000Z" }, now);
    expect(values).toMatchObject({ daysInServer: 0, accountDays: 10 });
    expect(memberValues({ ...mia, joinedAt: "2026-12-29T12:00:05.000Z" }, now).daysInServer).toBe(0);
  });

  test("an event from before the bot sent the facts has empty ones, and a text with them still works", () => {
    const event = eventValues({ type: "discord.member_joined", data: { server: { id: "100000000000000001", name: "My server" }, member: mia } }, now);
    expect(event.member).toEqual({ ...mia, roles: null, isBoosting: null, daysInServer: null, accountDays: null });
    expect(resolveTemplate('{{ event.member.roles | "no idea" }}{{ event.member.daysInServer }}', { event })).toBe("no idea");
    expect(resolveTemplate('{{ event.invite.name | "no idea" }}{{ event.invite.code }}', { event })).toBe("no idea");
  });

  test("roles read as their names", () => {
    expect(resolveTemplate("{{ event.member.roles }}", { event: eventValues({ type: "discord.member_left", data: { member: { ...mia, roles } } as never }, now) })).toBe("VIP, Mod");
  });

  test("an event without a Discord member stays as it is", () => {
    expect(eventValues(twitchRaid.sample)).toBe(twitchRaid.sample.data as never);
  });
});

describe("Try it", () => {
  const base = tryItEvent(discordMemberJoined.sample, {}, { id: "1", login: "me", name: "Me" }, now);

  test("shows the days and whether they boost, the same on any day", () => {
    const shown = Object.fromEntries(sampleValues(discordMemberJoined, tryItEvent(discordMemberJoined.sample, {}, { id: "1", login: "me", name: "Me" })).map(({ key, value }) => [key, value]));
    expect(shown).toMatchObject({ "member.daysInServer": 30, "member.accountDays": 365, "member.isBoosting": false });
  });

  test("runs with the days that were typed", () => {
    const typed = applySampleValues(discordMemberJoined, base, { "member.daysInServer": 3, "member.accountDays": 1e15, "member.isBoosting": true }, now);
    expect(typed.ok && eventValues(typed.event, now).member).toMatchObject({ daysInServer: 3, accountDays: 36_500, isBoosting: true });
  });
});

test("a workflow can check the facts, and one from before them is still fine", () => {
  const check = (field: string, op: string, value: unknown) =>
    validateDefinition(insertStep(definitionWithTrigger("discord.member_joined"), { from: "trigger", kind: "next" }, "flow.condition", { when: { all: [{ field, op, value }] } }).definition, { maxSteps: 10 } as never).issues;
  const plain = check("event.member.name", "contains", "mia");
  expect(check("event.member.roles", "contains", roles[0]!.id)).toEqual(plain);
  expect(check("event.member.daysInServer", "gte", 7)).toEqual(plain);
  expect(check("event.member.roles", "contains", "").map(({ code }) => code)).toContain("unfinished_check");
});
