import { afterEach, beforeEach, expect, it, setSystemTime } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import { deleteServerData, listServersToDelete, listServersToLeave, syncEndedServers } from "./cleanup";

const NOW = "2027-03-01T12:00:00.000Z";
const OLD = "2027-01-01T00:00:00.000Z";
const RECENT = "2027-02-28T00:00:00.000Z";
const LIMIT = new Date("2027-02-15T00:00:00.000Z");
beforeEach(() => void setSystemTime(new Date(NOW)));
afterEach(() => void setSystemTime());

const server = (guildId: string, values: TestRow = {}): TestRow => ({ guild_id: guildId, ended_at: null, removed_at: null, access_lost_at: null, ...values });
/** Not active: nobody manages it any more. */
const ended = (guildId: string, values: TestRow = {}) => server(guildId, { access_lost_at: OLD, ...values });

it("marks servers that ended, restarts the ones that may go on, and leaves the rest", async () => {
  const { client, tables, calls } = createServerTestClient({
    discord_servers: [
      server("fine"),
      server("back", { ended_at: OLD }),
      ended("new-end"),
      ended("old-end", { ended_at: OLD }),
      ended("gone", { removed_at: OLD }),
    ],
  });
  expect(await syncEndedServers(client)).toEqual({ ended: ["new-end"], returned: ["back"] });
  expect(tables.discord_servers?.map((row) => [row.guild_id, row.ended_at])).toEqual([
    ["fine", null],
    ["back", null],
    ["new-end", NOW],
    ["old-end", OLD],
    ["gone", null],
  ]);
  expect(calls.filter((call) => call.name === "restart_discord_posting").map((call) => call.args.p_guild_id)).toEqual(["back"]);
  expect(await syncEndedServers(client)).toEqual({ ended: [], returned: [] });
});

it("leaves only servers that ended long enough ago and still may not go on", async () => {
  const { client } = createServerTestClient({
    discord_servers: [
      ended("long-over", { ended_at: OLD }),
      ended("just-over", { ended_at: RECENT }),
      ended("not-marked"),
      server("paid-again", { ended_at: OLD }),
      ended("left", { ended_at: OLD, removed_at: OLD }),
    ],
  });
  expect((await listServersToLeave(client, LIMIT)).map((row) => row.guild_id)).toEqual(["long-over"]);
});

it("deletes only servers the bot left long enough ago", async () => {
  const { client, calls } = createServerTestClient(
    {
      discord_servers: [server("left-long-ago", { removed_at: OLD }), server("just-left", { removed_at: RECENT }), ended("still-in", { ended_at: OLD })],
    },
    { delete_discord_server_data: true },
  );
  expect((await listServersToDelete(client, LIMIT)).map((row) => row.guild_id)).toEqual(["left-long-ago"]);
  expect(await deleteServerData(client, "left-long-ago", { onlyIfGone: true })).toBe(true);
  expect(calls).toEqual([{ name: "delete_discord_server_data", args: { p_guild_id: "left-long-ago", p_only_if_gone: true } }]);
});

it("says when a server came back and was left alone, and deletes any server its owner asks to delete", async () => {
  const { client, calls } = createServerTestClient({}, { delete_discord_server_data: false });
  expect(await deleteServerData(client, "back", { onlyIfGone: true })).toBe(false);
  await deleteServerData(client, "back");
  expect(calls.map((call) => call.args.p_only_if_gone)).toEqual([true, false]);
});
