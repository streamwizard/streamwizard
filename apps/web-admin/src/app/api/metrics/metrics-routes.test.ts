import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

// A metrics route never answers a failed read as if there was nothing to show:
// it refuses the request, or says that the answer is incomplete. The page then
// says "Not up to date" (hooks/use-poll.ts).

const adminSession = await import("@/lib/auth/admin-session");
spyOn(adminSession, "getAdminSession").mockResolvedValue({ session: { userId: "admin-1", email: "" } } as Awaited<
  ReturnType<typeof adminSession.getAdminSession>
>);
spyOn(await import("@/lib/nodes/registry-nodes"), "getRegisteredNodeIds").mockResolvedValue(null);
spyOn(await import("@/lib/nodes/node-fleet"), "getFleet").mockResolvedValue([]);
spyOn(await import("@repo/supabase/queries/platform/events"), "listPlatformEvents").mockResolvedValue({ events: [], total: 0 } as never);
spyOn(await import("@repo/supabase/queries/obs-nodes/instance-details"), "getInstanceByIdWithOwner").mockResolvedValue({ user_id: "user-1" } as never);
spyOn(console, "warn").mockImplementation(() => {});

const metrics = await import("@repo/metrics");
type Query = "queryHttpRequests";
const queries = Object.keys(metrics)
  .filter((name) => /^query[A-Z]/.test(name))
  .map((name) => spyOn(metrics, name as Query));

// Only this org has the numbers of the server itself.
const org = process.env.INFLUXDB_ORG;
process.env.INFLUXDB_ORG = "streamwizard-prod";
beforeEach(() => queries.forEach((query) => query.mockResolvedValue([])));
afterAll(() => {
  if (org === undefined) delete process.env.INFLUXDB_ORG;
  else process.env.INFLUXDB_ORG = org;
  mock.restore();
});

/** Every way to call each route. A new route needs an entry here. */
const CALLS: Record<string, string[]> = {
  apps: ["?server=1", "?env=prod&app=rest-api"],
  backups: [""],
  eventsub: [""],
  http: [""],
  ingest: [""],
  obs: [""],
  "obs-instance/[instanceId]": ["", "?set=output", "?set=live"],
  status: [""],
  supabase: [""],
  traefik: ["?env=prod"],
  twitch: [""],
  vms: ["?host=pve1", "?host=pve1&vmid=100"],
  ws: [""],
};

async function call(route: string, search: string): Promise<{ upToDate: boolean }> {
  const { GET } = await import(`./${route}/route`);
  const response: Response = await GET(new Request(`http://localhost/api/metrics${search}`), {
    params: Promise.resolve({ instanceId: "instance-1" }),
  });
  return { upToDate: response.ok && !(await response.json()).incomplete };
}

test("every metrics route is checked here", () => {
  const routes = [...new Bun.Glob("**/route.ts").scanSync(import.meta.dir)].map((file) => file.replace("/route.ts", ""));
  expect(Object.keys(CALLS).sort()).toEqual(routes.sort());
});

describe.each(Object.entries(CALLS).flatMap(([route, searches]) => searches.map((search) => [route, search] as const)))("%s%s", (route, search) => {
  test("is up to date when every read works, also with nothing to show", async () => {
    expect(await call(route, search)).toEqual({ upToDate: true });
  });

  test("isn't up to date when InfluxDB doesn't answer", async () => {
    queries.forEach((query) => query.mockRejectedValue(new Error("influx down")));
    expect(await call(route, search)).toEqual({ upToDate: false });
  });

  test("isn't up to date when one read fails", async () => {
    queries.forEach((query) => query.mockClear());
    await call(route, search);
    const used = queries.filter((query) => query.mock.calls.length > 0);
    expect(used.length).toBeGreaterThan(0);
    for (const query of used) {
      query.mockRejectedValue(new Error("one query down"));
      expect(await call(route, search)).toEqual({ upToDate: false });
      query.mockResolvedValue([]);
    }
  });
});

test("a reading that failed is null, so a page can tell it from nothing running", async () => {
  const read = async (route: "obs" | "ingest") => {
    const { GET } = await import(`./${route}/route`);
    return (await GET(new Request("http://localhost/api/metrics"))).json();
  };
  expect(await read("obs")).toMatchObject({ nodeSnapshot: [], instanceSnapshot: [] });
  expect(await read("ingest")).toMatchObject({ hostCpu: [], activeSignals: [] });
  queries.forEach((query) => query.mockRejectedValue(new Error("influx down")));
  expect(await read("obs")).toMatchObject({ nodeSnapshot: null, instanceSnapshot: null });
  expect(await read("ingest")).toMatchObject({ hostCpu: null, activeSignals: null });
});
