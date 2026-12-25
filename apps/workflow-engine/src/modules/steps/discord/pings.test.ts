import { describe, expect, test } from "bun:test";
import { pingFor } from "./pings";
import { BOT, CHAT, fakeDiscord, MINE, OWNER, THEIR_ROLE, VIEWER, VIP } from "./test-kit";

const discord = fakeDiscord();
const place = { server: { id: MINE, name: "Server", addedBy: OWNER }, channelId: CHAT, botId: BOT };
const scope = { event: { member: { id: VIEWER, name: "Viewer" }, user: { name: "@everyone" } }, steps: {} };

const ping = (setting: string, over: Partial<typeof place> = {}) => pingFor(setting, scope, { ...place, ...over });

describe("who a message pings", () => {
  test("nobody, unless it was picked", async () => {
    expect(await ping("")).toEqual({ line: "", allowed: { parse: [] } });
  });

  test("everyone and here, when both the bot and whoever added it may", async () => {
    discord.state.channelPermissions = String(1n << 17n);
    expect(await ping("everyone")).toEqual({ line: "@everyone", allowed: { parse: ["everyone"] } });
    expect(await ping("here")).toEqual({ line: "@here", allowed: { parse: ["everyone"] } });
  });

  test("not everyone when the bot may but whoever added it may not", async () => {
    discord.state.channelPermissions = String(1n << 17n);
    expect(await ping("everyone", { server: { ...place.server, addedBy: VIEWER } })).toMatchObject({ line: "", allowed: { parse: [] }, leftOut: expect.stringContaining("may not ping @everyone there itself") });
    // In that channel it may.
    discord.state.memberPermissions[VIEWER] = String(1n << 17n);
    expect(await ping("everyone", { server: { ...place.server, addedBy: VIEWER } })).toEqual({ line: "@everyone", allowed: { parse: ["everyone"] } });
    // Left the server since.
    expect(await ping("everyone", { server: { ...place.server, addedBy: "200000000000000077" } })).toMatchObject({ line: "", leftOut: expect.any(String) });
  });

  test("not everyone when the bot may not", async () => {
    expect(await ping("here")).toMatchObject({ line: "", allowed: { parse: [] }, leftOut: expect.stringContaining("needs Mention Everyone") });
  });

  test("one role: anyone may ping it, or the bot has Mention Everyone", async () => {
    expect(await ping(VIP)).toMatchObject({ line: "", leftOut: expect.stringContaining("needs Mention Everyone") });
    discord.state.channelPermissions = String(1n << 17n);
    expect(await ping(VIP)).toEqual({ line: `<@&${VIP}>`, allowed: { parse: [], roles: [VIP] } });
    discord.state.channelPermissions = "0";
    const vip = discord.state.guilds[MINE]?.roles.find(({ id }) => id === VIP);
    if (vip) vip.mentionable = true;
    expect(await ping(VIP)).toEqual({ line: `<@&${VIP}>`, allowed: { parse: [], roles: [VIP] } });
  });

  test("no role of another server, and not the one that is everybody", async () => {
    discord.state.channelPermissions = String(1n << 17n);
    for (const id of [THEIR_ROLE, MINE]) expect(await ping(id)).toMatchObject({ line: "", allowed: { parse: [] }, leftOut: "that role isn't in your Discord server" });
  });

  test("one member, from a value of the workflow", async () => {
    expect(await ping("{{ event.member.id }}")).toEqual({ line: `<@${VIEWER}>`, allowed: { parse: [], users: [VIEWER] } });
    expect(await ping("{{ event.user.name }}")).toMatchObject({ line: "", allowed: { parse: [] }, leftOut: "there was no Discord member to ping" });
  });
});
