import { expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { createTestClient } from "../../lib/test-client";
import { getUserListStats, listUsers, listUserTickets, type UserListFilters } from "./admin-users";

const USER = { userId: "user-1", discordUserId: "30000", guildId: "1" };

/** `[account, Discord account]` of the opener now and of whoever it was opened for. */
const ticket = (id: string, opener: [string | null, string], form: [string | null, string | null], guild_id = "1") => ({
  id,
  guild_id,
  opener_user_id: opener[0],
  opener_discord_user_id: opener[1],
  form_user_id: form[0],
  form_discord_user_id: form[1],
});

test("staff find a user's tickets by account or Discord id, also when one was handed over", async () => {
  const client = createTestClient({
    discord_tickets: [
      ticket("their own", ["user-1", "30000"], ["user-1", "30000"]),
      ticket("handed to somebody else", ["user-2", "40000"], ["user-1", "30000"]),
      ticket("handed to them", ["user-1", "30000"], ["user-2", "40000"]),
      ticket("handed on, from before they linked", [null, "40000"], [null, "30000"]),
      ticket("handed on, from another Discord account", ["user-2", "40000"], ["user-1", "30001"]),
      ticket("somebody else's", ["user-2", "40000"], ["user-2", "40000"]),
      ticket("somebody else's, form removed", [null, "40000"], [null, null]),
      ticket("in another server", [null, "30000"], [null, "30000"], "2"),
    ],
  });
  expect((await listUserTickets(client, USER)).map((row) => row.id)).toEqual([
    "their own",
    "handed to somebody else",
    "handed to them",
    "handed on, from before they linked",
    "handed on, from another Discord account",
  ]);
});

const MANY = Array.from({ length: 5000 }, (_, i) => ({ user_id: `87200000-0000-4000-8000-${String(i).padStart(12, "0")}` }));

/** 5000 users with a plan, Twitch and Discord, behind a server that refuses an address that is too long. */
function clientWithManyUsers() {
  const asked: { url: URL; args: unknown }[] = [];
  const client = createClient<Database>("http://db.test", "key", {
    global: {
      fetch: (async (address: string, init: RequestInit) => {
        const url = new URL(address);
        if (address.length > 8000) return new Response("URI too long", { status: 414 });
        const one = url.pathname.endsWith("/rpc/admin_find_users");
        if (one) asked.push({ url, args: init.body ? JSON.parse(init.body as string) : Object.fromEntries(url.searchParams) });
        const rows = one
          ? [{ id: MANY[0]!.user_id, name: "Anna", email: null, avatar_url: null, created_at: "2026-01-01T00:00:00Z", user_roles: [{ role: "admin" }] }]
          : url.searchParams.get("user_id")
            ? []
            : MANY.slice(0, 1000);
        return Response.json(rows, { headers: { "content-range": "0-0/5000" } });
      }) as unknown as typeof fetch,
    },
  });
  return { client, asked };
}

test.each<UserListFilters>([{ filter: "paying" }, { filter: "discord" }, { filter: "no_twitch" }, { filter: "admin" }, { search: " an " }])(
  "the user list finds one page of many users with %p",
  async (filters) => {
    const { client, asked } = clientWithManyUsers();
    const { users, total } = await listUsers(client, { ...filters, sort: "name" }, 3, 25);
    expect(users.map((user) => [user.name, user.roles])).toEqual([["Anna", ["admin"]]]);
    expect(total).toBe(5000);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.args).toEqual(filters.filter ? { p_filter: filters.filter } : { p_search: "an" });
    expect(Object.fromEntries(asked[0]!.url.searchParams)).toMatchObject({ order: "name.asc", offset: "50", limit: "25" });
  },
);

test("the number of paying users is all of them", async () => {
  const { client, asked } = clientWithManyUsers();
  expect((await getUserListStats(client)).paying).toBe(5000);
  expect(asked[0]!.args).toEqual({ p_filter: "paying" });
});
