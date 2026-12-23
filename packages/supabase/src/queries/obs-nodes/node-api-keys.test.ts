import { expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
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
