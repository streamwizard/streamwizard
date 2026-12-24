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

test("getActiveIngestNodeHosts: null only when no node is ready", async () => {
  expect(await getActiveIngestNodeHosts(empty)).toBeNull();
  await expect(getActiveIngestNodeHosts(failing)).rejects.toMatchObject({ message: "boom" });
});

const HOSTS = { public_hostname: "ingest.test", public_ip: null, tailscale_ip: null };
// The most recently claimed node first, as the query asks for them.
const NODES = [
  { ready: false, hosts: { ...HOSTS, public_hostname: "new.test" } },
  { ready: true, hosts: HOSTS },
];
/** A database with NODES; without the ready_at column it refuses to filter on it. */
const withNodes = (hasReadyAt: boolean) =>
  createClient<Database>("http://db.test", "key", {
    global: {
      fetch: (async (input: string) => {
        const params = new URL(input).searchParams;
        expect(params.get("status")).toBe("eq.linked");
        expect(params.get("order")).toBe("created_at.desc");
        const onlyReady = params.get("ready_at") === "not.is.null";
        if (onlyReady && !hasReadyAt) {
          return Response.json({ code: "42703", message: "column ingest_nodes.ready_at does not exist" }, { status: 400 });
        }
        return Response.json(NODES.filter((n) => n.ready || !onlyReady).slice(0, 1).map((n) => n.hosts));
      }) as unknown as typeof fetch,
    },
  });

test("getActiveIngestNodeHosts: a claimed node whose ingest doesn't run yet gets no streams", async () => {
  expect(await getActiveIngestNodeHosts(withNodes(true))).toEqual(HOSTS);
});

test("getActiveIngestNodeHosts: every linked node counts on a database without ready_at", async () => {
  expect(await getActiveIngestNodeHosts(withNodes(false))).toMatchObject({ public_hostname: "new.test" });
});

test("lookupIngestNodeByApiKeyHash: null only for a key we don't know", async () => {
  expect(await lookupIngestNodeByApiKeyHash(empty, "hash")).toBeNull();
  await expect(lookupIngestNodeByApiKeyHash(failing, "hash")).rejects.toMatchObject({ message: "boom" });
});
