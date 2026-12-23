import { expect, test } from "bun:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { lookupIngestNodeByApiKeyHash } from "../ingest/nodes";
import { getNodeCommandKeyEncrypted, getNodeCommandKeyHash, lookupNodeByApiKeyHash } from "./node-api-keys";

// Every caller reads null as "no such key", and some cache it, so a failed
// read has to throw instead.
const clientAnswering = (response: () => Response) =>
  createClient<Database>("http://db.test", "key", {
    global: { fetch: (async () => response()) as unknown as typeof fetch },
  });
const failing = clientAnswering(() => Response.json({ message: "boom" }, { status: 500 }));
const empty = clientAnswering(() => Response.json([]));

const lookups = { lookupNodeByApiKeyHash, getNodeCommandKeyHash, getNodeCommandKeyEncrypted };

for (const [name, lookup] of Object.entries(lookups)) {
  test(`${name}: null when there is no such key`, async () => {
    expect(await lookup(empty, "id")).toBeNull();
  });

  test(`${name}: throws when the read fails`, async () => {
    await expect(lookup(failing, "id")).rejects.toMatchObject({ message: "boom" });
  });
}

// The in-memory client can't show what PostgREST is asked, so this reads the
// request: the node is joined with `!inner` and filtered, which leaves a key
// out when its node is not linked.
test.each([
  ["lookupNodeByApiKeyHash", "obs_nodes", (client: SupabaseClient<Database>) => lookupNodeByApiKeyHash(client, "hash")],
  ["lookupIngestNodeByApiKeyHash", "ingest_nodes", (client: SupabaseClient<Database>) => lookupIngestNodeByApiKeyHash(client, "hash")],
])("%s asks for the key of a linked node only", async (_name, relation, lookup) => {
  const sent: URLSearchParams[] = [];
  const client = createClient<Database>("http://db.test", "key", {
    global: {
      fetch: (async (input: RequestInfo | URL) => {
        sent.push(new URL(String(input instanceof Request ? input.url : input)).searchParams);
        return Response.json([]);
      }) as unknown as typeof fetch,
    },
  });

  expect(await lookup(client)).toBeNull();
  expect(sent[0]!.get("select")).toContain(`${relation}!inner(status)`);
  expect(sent[0]!.get(`${relation}.status`)).toBe("eq.linked");
  expect(sent[0]!.get("key_hash")).toBe("eq.hash");
});
