import { describe, expect, it } from "bun:test";
import { createServerTestClient } from "../../../lib/server-test-client";
import {
  addServerViewer,
  claimServerViewers,
  countServerViewers,
  findLinkedViewer,
  finishViewerChecks,
  getViewerLink,
  linkViewer,
  removeServerViewer,
  rescheduleViewerChecks,
  syncServerViewers,
  unlinkViewer,
} from "./viewers";

const link = (discordId: string) => ({
  discord_user_id: discordId,
  twitch_user_id: `t${discordId}`,
  twitch_login: `login${discordId}`,
  twitch_display_name: `Name${discordId}`,
});
const viewer = (guildId: string, discordId: string) => ({
  guild_id: guildId,
  discord_user_id: discordId,
  created_at: "2027-01-01T00:00:00.000Z",
  next_check_at: "2027-01-01T00:00:00.000Z",
  claimed_at: "2027-01-01T00:00:00.000Z",
  discord_viewer_links: link(discordId),
});
const server = (guildId: string, userId: string, removedAt: string | null = null) => ({
  guild_id: guildId,
  user_id: userId,
  removed_at: removedAt,
});

describe("findLinkedViewer", () => {
  const setUp = () =>
    createServerTestClient({
      discord_servers: [
        server("one", "u1"),
        server("two", "u1"),
        server("left", "u1", "2027-01-01T00:00:00Z"),
        server("other", "u2"),
      ],
      discord_server_viewers: [
        viewer("two", "5"),
        viewer("one", "5"),
        viewer("left", "5"),
        viewer("other", "6"),
        viewer("left", "7"),
      ],
      discord_viewer_links: [link("5"), link("6"), link("7"), link("8")],
    }).client;
  const five = {
    discord_user_id: "5",
    twitch_user_id: "t5",
    twitch_login: "login5",
    twitch_display_name: "Name5",
    guildIds: ["one", "two"],
  };

  it("finds somebody by either account, with only the servers that still count", async () => {
    expect(await findLinkedViewer(setUp(), "u1", { discordUserId: "5" })).toEqual(five);
    expect(await findLinkedViewer(setUp(), "u1", { twitchUserId: "t5" })).toEqual(five);
  });

  it("gives nothing away about somebody who is linked but not in this account's servers", async () => {
    // In another account's server, in one the bot has left, in none at all, and not linked.
    for (const discordUserId of ["6", "7", "8", "9"])
      expect(await findLinkedViewer(setUp(), "u1", { discordUserId })).toBeNull();
    expect(await findLinkedViewer(setUp(), "u2", { twitchUserId: "t5" })).toBeNull();
  });

  it("answers null for an account without a server", async () => {
    expect(await findLinkedViewer(setUp(), "u3", { discordUserId: "5" })).toBeNull();
  });
});

describe("the link of an account", () => {
  it("is found by either account", async () => {
    const { client } = createServerTestClient({ discord_viewer_links: [link("5"), link("6")] });
    expect((await getViewerLink(client, { discordUserId: "6" }))?.twitch_user_id).toBe("t6");
    expect((await getViewerLink(client, { twitchUserId: "t5" }))?.discord_user_id).toBe("5");
    expect(await getViewerLink(client, { twitchUserId: "5" })).toBeNull();
  });

  it("is made and ended with the ids in the right place", async () => {
    const { client, calls } = createServerTestClient({}, { link_discord_viewer: true, unlink_discord_viewer: false });
    expect(
      await linkViewer(client, { discordUserId: "5", twitchUserId: "t5", twitchLogin: "a", twitchDisplayName: "A" }),
    ).toBe(true);
    expect(await unlinkViewer(client, { discordUserId: "5" })).toBe(false);
    await unlinkViewer(client, { twitchUserId: "t5" });
    expect(calls.map((call) => call.args)).toEqual([
      { p_discord_user_id: "5", p_twitch_user_id: "t5", p_twitch_login: "a", p_twitch_display_name: "A" },
      { p_discord_user_id: "5" },
      { p_twitch_user_id: "t5" },
    ]);
  });
});

describe("who is in a server", () => {
  const ASKED = new Date("2027-03-01T12:00:00.000Z");
  const people = (rows: Record<string, unknown>[] | undefined) =>
    rows?.map((row) => `${row.guild_id}:${row.discord_user_id}`).sort();

  it("adds a linked person once, and nobody else", async () => {
    const { client, tables } = createServerTestClient({
      discord_viewer_links: [link("5")],
      discord_server_viewers: [viewer("one", "5")],
    });
    expect(await addServerViewer(client, "one", "5")).toBe(true);
    expect(await addServerViewer(client, "two", "5")).toBe(true);
    expect(await addServerViewer(client, "one", "6")).toBe(false);
    expect(people(tables.discord_server_viewers)).toEqual(["one:5", "two:5"]);
    // Still being looked at: joining again doesn't start that over.
    expect(tables.discord_server_viewers?.[0]?.claimed_at).not.toBeNull();
  });

  it("removes a person from one server only", async () => {
    const { client, tables } = createServerTestClient({
      discord_server_viewers: [viewer("one", "5"), viewer("two", "5"), viewer("one", "6")],
    });
    await removeServerViewer(client, "one", "5");
    expect(people(tables.discord_server_viewers)).toEqual(["one:6", "two:5"]);
  });

  it("follows the member list: who is linked comes in, who left goes out", async () => {
    const { client, tables } = createServerTestClient({
      discord_viewer_links: [link("5"), link("6"), link("7")],
      discord_server_viewers: [viewer("one", "5"), viewer("one", "6"), viewer("two", "5")],
    });
    // 8 is a member who isn't linked, 7 one we didn't know of.
    expect(await syncServerViewers(client, "one", ["6", "7", "8"], ASKED)).toEqual({ joined: ["7"], left: ["5"] });
    expect(people(tables.discord_server_viewers)).toEqual(["one:6", "one:7", "two:5"]);
  });

  it("keeps somebody who came in after the member list was asked for", async () => {
    const { client, tables } = createServerTestClient({
      discord_server_viewers: [{ ...viewer("one", "5"), created_at: "2027-03-01T12:00:01.000Z" }],
    });
    expect(await syncServerViewers(client, "one", ["6"], ASKED)).toEqual({ joined: [], left: [] });
    expect(people(tables.discord_server_viewers)).toEqual(["one:5"]);
  });

  it("removes nobody by a member list that didn't load", async () => {
    const { client, tables } = createServerTestClient({ discord_server_viewers: [viewer("one", "5")] });
    await expect(syncServerViewers(client, "one", [], ASKED)).rejects.toThrow("member list is empty");
    expect(tables.discord_server_viewers).toHaveLength(1);
  });

  it("handles more people than fit in one request", async () => {
    const ids = Array.from({ length: 2300 }, (_, n) => String(10_000 + n));
    const { client, tables, calls } = createServerTestClient({
      discord_viewer_links: ids.map(link),
      discord_server_viewers: ids.slice(0, 1200).map((id) => viewer("one", id)),
    });
    const { joined, left } = await syncServerViewers(client, "one", ids.slice(1100), ASKED);
    expect([joined.length, left.length]).toEqual([1100, 1100]);
    expect(people(tables.discord_server_viewers)).toEqual(ids.slice(1100).map((id) => `one:${id}`));
    expect(calls.map(({ name }) => name)).toEqual(["linked_discord_users"]);
  });

  it("asks about a server with 50,000 members in five requests", async () => {
    const ids = Array.from({ length: 50_000 }, (_, n) => String(100_000 + n));
    const { client, calls } = createServerTestClient({ discord_viewer_links: [link(ids[0]!), link(ids.at(-1)!)] });
    expect((await syncServerViewers(client, "one", ids, ASKED)).joined).toEqual([ids[0]!, ids.at(-1)!]);
    expect(calls).toHaveLength(5);
    expect(calls.flatMap(({ args }) => args.p_discord_user_ids as string[])).toEqual(ids);
  });
});

describe("looking at their Twitch status", () => {
  const at = new Date("2027-03-01T13:00:00.000Z");
  const checks = (rows: Record<string, unknown>[] | undefined) =>
    rows?.map((row) => [
      row.guild_id,
      row.discord_user_id,
      row.next_check_at === at.toISOString(),
      row.claimed_at === null,
    ]);

  it("claims with its limits", async () => {
    const due = [{ guild_id: "one", discord_user_id: "5", twitch_user_id: "t5", twitch_login: "login5" }];
    const { client, calls } = createServerTestClient({}, { claim_discord_server_viewers: due });
    expect(await claimServerViewers(client, { limit: 20, perServer: 5 })).toMatchObject(due);
    expect(calls[0]?.args).toEqual({ p_limit: 20, p_per_server: 5 });
  });

  it("finishes the people of one server until the next time", async () => {
    const { client, tables } = createServerTestClient({
      discord_server_viewers: [viewer("one", "5"), viewer("one", "6"), viewer("two", "5")],
    });
    await finishViewerChecks(client, "one", ["5"], at);
    expect(checks(tables.discord_server_viewers)).toEqual([
      ["one", "5", true, true],
      ["one", "6", false, false],
      ["two", "5", false, false],
    ]);
  });

  it("moves everybody of a server", async () => {
    const { client, tables } = createServerTestClient({
      discord_server_viewers: [viewer("one", "5"), viewer("one", "6"), viewer("two", "5")],
    });
    await rescheduleViewerChecks(client, "one", at);
    expect(checks(tables.discord_server_viewers)).toEqual([
      ["one", "5", true, true],
      ["one", "6", true, true],
      ["two", "5", false, false],
    ]);
  });
});

describe("countServerViewers", () => {
  it("counts the linked viewers of this server only", async () => {
    const { client } = createServerTestClient({
      discord_server_viewers: [viewer("one", "5"), viewer("one", "6"), viewer("two", "5")],
    });
    expect(await countServerViewers(client, "one")).toBe(2);
    expect(await countServerViewers(client, "three")).toBe(0);
  });
});
