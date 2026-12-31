import { expect, test } from "bun:test";
import { createServerTestClient, type TestRow } from "../../lib/server-test-client";
import { listLiveLinkedBroadcasters, listLiveRoleGrants } from "./live-role";

type Client = Parameters<typeof listLiveLinkedBroadcasters>[0];

/** The database refuses a request with more ids than fit in its address, and answers 1000 rows at most. */
function clientWith(tables: Parameters<typeof createServerTestClient>[0]): Client {
  const { client } = createServerTestClient(tables);
  const from = (table: "discord_live_roles") => {
    const query = client.from(table) as unknown as { in: (column: string, ids: unknown[]) => unknown };
    const filter = query.in;
    query.in = (column, ids) => {
      if (ids.length > 100) throw new Error("URI too long");
      return filter(column, ids);
    };
    return query;
  };
  return { from } as unknown as Client;
}

const people = Array.from({ length: 1500 }, (_, i) => ({ broadcasterId: String(100_000 + i), userId: `user-${i}`, discordUserId: String(700_000 + i) }));

test("listLiveLinkedBroadcasters finds everybody who is live, linked and wants the role, however many there are", async () => {
  const [offline, notLinked, optedOut, ...wanted] = people;
  const client = clientWith({
    broadcaster_live_status: people.map((person): TestRow => ({ broadcaster_id: person.broadcasterId, is_live: person !== offline })),
    integrations_twitch: people.map(({ broadcasterId, userId }) => ({ user_id: userId, twitch_user_id: broadcasterId })),
    integrations_discord: people.filter((person) => person !== notLinked).map(({ userId, discordUserId }) => ({ user_id: userId, discord_user_id: discordUserId })),
    user_preferences: people.map((person) => ({ user_id: person.userId, discord_live_role: person !== optedOut })),
  });
  const found = await listLiveLinkedBroadcasters(client);
  expect(found).toHaveLength(1497);
  expect(found).toEqual(wanted);
});

test("listLiveRoleGrants gives everybody with the role, the newest first", async () => {
  const grants = people.map(({ discordUserId }, i) => ({ discord_user_id: discordUserId, granted_at: new Date(Date.UTC(2027, 0, 1) - i * 1000).toISOString() }));
  const found = await listLiveRoleGrants(clientWith({ discord_live_roles: grants }));
  expect(found).toHaveLength(1500);
  expect(found.map((row) => row.discord_user_id)).toEqual(people.map((person) => person.discordUserId));
});
