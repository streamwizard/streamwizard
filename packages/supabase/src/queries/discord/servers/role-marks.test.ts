import { describe, expect, it } from "bun:test";
import { createViewerTestClient } from "../../../lib/viewer-test-client";
import { findOwnRoleChanges, markRoleChanges } from "./role-marks";

const NOW = new Date("2027-03-01T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const anna = { guildId: "one", discordUserId: "5" };

describe("role marks", () => {
  it("knows our own change for 5 minutes", async () => {
    const { client } = createViewerTestClient({});
    await markRoleChanges(client, { ...anna, roleIds: ["r1"] }, minutesAgo(4));
    await markRoleChanges(client, { ...anna, roleIds: ["r2"] }, minutesAgo(5));
    expect(await findOwnRoleChanges(client, { ...anna, roleIds: ["r1", "r2", "r3"] }, NOW)).toEqual(new Set(["r1"]));
  });

  it("starts the 5 minutes again with every change", async () => {
    const { client, tables } = createViewerTestClient({});
    await markRoleChanges(client, { ...anna, roleIds: ["r1", "r2"] }, minutesAgo(60));
    await markRoleChanges(client, { ...anna, roleIds: ["r1"] }, minutesAgo(1));
    expect(await findOwnRoleChanges(client, { ...anna, roleIds: ["r1", "r2"] }, NOW)).toEqual(new Set(["r1"]));
    expect(tables.discord_role_marks).toHaveLength(2);
  });

  it("says nothing about somebody else, or another server", async () => {
    const { client } = createViewerTestClient({});
    await markRoleChanges(client, { ...anna, roleIds: ["r1"] }, NOW);
    expect(await findOwnRoleChanges(client, { ...anna, discordUserId: "6", roleIds: ["r1"] }, NOW)).toEqual(new Set());
    expect(await findOwnRoleChanges(client, { ...anna, guildId: "two", roleIds: ["r1"] }, NOW)).toEqual(new Set());
  });
});
