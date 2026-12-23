import { expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { getActiveIngestNodeHosts, lookupIngestNodeByApiKeyHash } from "./nodes";

const clientAnswering = (response: () => Response) =>
  createClient<Database>("http://db.test", "key", {
    global: { fetch: (async () => response()) as unknown as typeof fetch },
  });
const failing = clientAnswering(() => Response.json({ message: "boom" }, { status: 500 }));
const empty = clientAnswering(() => Response.json([]));

test("getActiveIngestNodeHosts: null only when no node is linked", async () => {
  expect(await getActiveIngestNodeHosts(empty)).toBeNull();
  await expect(getActiveIngestNodeHosts(failing)).rejects.toMatchObject({ message: "boom" });
});

test("lookupIngestNodeByApiKeyHash: null only for a key we don't know", async () => {
  expect(await lookupIngestNodeByApiKeyHash(empty, "hash")).toBeNull();
  await expect(lookupIngestNodeByApiKeyHash(failing, "hash")).rejects.toMatchObject({ message: "boom" });
});
