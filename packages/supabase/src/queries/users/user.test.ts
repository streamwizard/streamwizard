import { describe, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import { createTestClient } from "../../lib/test-client";
import type { Database } from "../../types/supabase";
import { getTwitchIntegrationByBroadcasterId, getTwitchUsernames, getUserNames, hasProfile, hasTwitchLogin, updateTwitchTokens } from "./user";

const tokens = {
  access_token_ciphertext: "a",
  access_token_iv: "b",
  access_token_tag: "c",
  refresh_token_ciphertext: "d",
  refresh_token_iv: "e",
  refresh_token_tag: "f",
};

// The chain updateTwitchTokens calls: from().update().eq().select().
function fakeClient(result: { data: unknown[] | null; error: unknown }) {
  const chain = { update: () => chain, eq: () => chain, select: async () => result };
  return { from: () => chain } as unknown as Parameters<typeof updateTwitchTokens>[0];
}

describe("updateTwitchTokens", () => {
  test("ok when the Twitch row was updated", async () => {
    const { error } = await updateTwitchTokens(fakeClient({ data: [{ user_id: "u1" }], error: null }), "u1", tokens);
    expect(error).toBeNull();
  });

  test("an error when no Twitch row matched, so the tokens aren't lost silently", async () => {
    const { error } = await updateTwitchTokens(fakeClient({ data: [], error: null }), "u1", tokens);
    expect(error).toBeInstanceOf(Error);
  });

  test("passes a database error through", async () => {
    const dbError = new Error("boom");
    const { error } = await updateTwitchTokens(fakeClient({ data: null, error: dbError }), "u1", tokens);
    expect(error).toBe(dbError);
  });
});

const clientAnswering = (response: () => Response) =>
  createClient<Database>("http://db.test", "key", {
    global: { fetch: (async () => response()) as unknown as typeof fetch },
  });

describe("names of many users at once", () => {
  const ids = Array.from({ length: 250 }, (_, i) => `u${i}`);
  /** Answers a row for each id in the URL, and refuses more than 100 of them, like the gateway does with a long URL. */
  const clientFor = (idColumn: string, toRow: (id: string) => object) =>
    createClient<Database>("http://db.test", "key", {
      global: {
        fetch: (async (input: string) => {
          const asked = new URL(input).searchParams.get(idColumn)!.slice("in.(".length, -1).split(",");
          return asked.length > 100 ? new Response("URI too long", { status: 414 }) : Response.json(asked.map(toRow));
        }) as unknown as typeof fetch,
      },
    });

  test("getTwitchUsernames", async () => {
    const client = clientFor("user_id", (id) => ({ user_id: id, twitch_username: `twitch_${id}` }));
    expect(await getTwitchUsernames(client, [...ids, "u0"])).toEqual(new Map(ids.map((id) => [id, `twitch_${id}`])));
    expect(await getTwitchUsernames(client, [])).toEqual(new Map());
  });

  test("getUserNames", async () => {
    const client = clientFor("id", (id) => ({ id, name: `name ${id}` }));
    expect(await getUserNames(client, [...ids, "u0"])).toEqual(new Map(ids.map((id) => [id, `name ${id}`])));
    expect(await getUserNames(client, [])).toEqual(new Map());
  });
});

describe("hasProfile", () => {
  test("says whether this account's own profile is there", async () => {
    const client = createTestClient({ users: [{ id: "u1" }] });
    expect(await hasProfile(client, "u1")).toBe(true);
    expect(await hasProfile(client, "u2")).toBe(false);
  });

  test("a failed read throws, so no account looks deleted", async () => {
    const failing = clientAnswering(() => Response.json({ message: "boom" }, { status: 500 }));
    await expect(hasProfile(failing, "u1")).rejects.toMatchObject({ message: "boom" });
  });
});

test("hasTwitchLogin: only for this account's own row, and only with a login in it", async () => {
  const client = createTestClient({
    integrations_twitch: [
      { user_id: "u1", access_token_ciphertext: "encrypted" },
      { user_id: "u2", access_token_ciphertext: null },
    ],
  });
  expect(await hasTwitchLogin(client, "u1")).toBe(true);
  expect(await hasTwitchLogin(client, "u2")).toBe(false);
  expect(await hasTwitchLogin(client, "u3")).toBe(false);
});

describe("getTwitchIntegrationByBroadcasterId", () => {
  test("no account for the broadcaster is null data without an error", async () => {
    const { data, error } = await getTwitchIntegrationByBroadcasterId(clientAnswering(() => Response.json([])), "1");
    expect(data).toBeNull();
    expect(error).toBeNull();
  });

  test("a failed read is an error", async () => {
    const failing = clientAnswering(() => Response.json({ message: "boom" }, { status: 500 }));
    const { data, error } = await getTwitchIntegrationByBroadcasterId(failing, "1");
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });
});
