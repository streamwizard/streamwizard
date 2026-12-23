import { test, expect, beforeEach } from "bun:test";
import {
  INSTANCE_NETWORK_LABEL,
  ensureInstanceNetwork,
  peersFromEnv,
  reconcileInstanceNetworks,
  rejoinInstanceNetworks,
  removeInstanceNetwork,
} from "./instance-network";

const err = (statusCode: number, message = "boom") => Object.assign(new Error(message), { statusCode });

// In-memory stand-in for the dockerode network API.
interface FakeNet { Labels: Record<string, string>; Options?: Record<string, string>; Containers: Record<string, object> }
let nets: Record<string, FakeNet>;
let existing: Set<string>; // containers Docker knows about
let calls: string[];

const docker: any = {
  getNetwork: (name: string) => ({
    inspect: async () => {
      if (!nets[name]) throw err(404);
      return nets[name];
    },
    connect: async ({ Container }: { Container: string }) => {
      calls.push(`connect ${name} ${Container}`);
      if (!existing.has(Container)) throw err(404, "no such container");
      if (nets[name]!.Containers[Container]) throw err(403, `endpoint with name ${Container} already exists in network ${name}`);
      nets[name]!.Containers[Container] = {};
    },
    disconnect: async ({ Container }: { Container: string }) => {
      calls.push(`disconnect ${name} ${Container}`);
      if (!nets[name]!.Containers[Container]) throw err(403, `container ${Container} is not connected to network ${name}`);
      delete nets[name]!.Containers[Container];
    },
    remove: async () => {
      calls.push(`remove ${name}`);
      if (Object.keys(nets[name]!.Containers).length) throw err(403, "has active endpoints");
      delete nets[name];
    },
  }),
  createNetwork: async (opts: any) => {
    calls.push(`create ${opts.Name}`);
    if (nets[opts.Name]) throw err(409, `network with name ${opts.Name} already exists`);
    nets[opts.Name] = { Labels: opts.Labels, Options: opts.Options, Containers: {} };
  },
  // Container ids double as names here.
  listContainers: async (opts: any) =>
    Object.keys(nets[opts.filters.network[0]]?.Containers ?? {}).map((Id) => ({ Id, Names: [`/${Id}`] })),
  listNetworks: async (opts: any) => {
    const label = opts.filters.label[0];
    return Object.entries(nets)
      .filter(([, n]) => label in n.Labels)
      .map(([Name, n]) => ({ Name, Labels: n.Labels }));
  },
};

const peers = { manager: "mgr", shared: ["net", "ingest"] };

beforeEach(() => {
  nets = {};
  existing = new Set(["mgr", "net", "ingest"]);
  calls = [];
});

test("creates a labelled network and joins manager + shared containers", async () => {
  const name = await ensureInstanceNetwork(docker, "obs-net", "i1", peers);
  expect(name).toBe("obs-net-i1");
  expect(nets[name]!.Labels).toEqual({ [INSTANCE_NETWORK_LABEL]: "i1" });
  expect(Object.keys(nets[name]!.Containers).sort()).toEqual(["ingest", "mgr", "net"]);
});

test("the network's interface has a name the firewall of the instances matches", async () => {
  await ensureInstanceNetwork(docker, "obs-net", "3f2b8c1d-9a47-4e0e-8f5b-6c1d2e3f4a5b", peers);
  const bridge = Object.values(nets)[0]!.Options!["com.docker.network.bridge.name"]!;
  expect(bridge).toBe("br-obs-3f2b8c1d");
  expect(bridge.length).toBeLessThanOrEqual(15); // Linux refuses a longer one

  const rules = await Bun.$`bash ${import.meta.dir}/../../scripts/instance-firewall.sh rules`.text();
  const matched = [...rules.matchAll(/ifname (?:!= )?"([^"]+)\*"/g)].map((m) => m[1]!);
  expect(matched).toHaveLength(3);
  for (const prefix of matched) expect(bridge.startsWith(prefix)).toBe(true);
});

test("reuses an existing network and ignores already-connected peers", async () => {
  await ensureInstanceNetwork(docker, "obs-net", "i1", peers);
  calls = [];
  await ensureInstanceNetwork(docker, "obs-net", "i1", peers);
  expect(calls.filter((c) => c.startsWith("create"))).toEqual([]);
});

test("a missing shared container is skipped, a missing manager throws", async () => {
  existing.delete("ingest");
  await ensureInstanceNetwork(docker, "obs-net", "i1", peers);
  expect(Object.keys(nets["obs-net-i1"]!.Containers).sort()).toEqual(["mgr", "net"]);

  existing.delete("mgr");
  await expect(ensureInstanceNetwork(docker, "obs-net", "i2", peers)).rejects.toThrow(/manager mgr/);
});

test("remove disconnects remaining peers, then removes the network", async () => {
  await ensureInstanceNetwork(docker, "obs-net", "i1", peers);
  await removeInstanceNetwork(docker, "obs-net-i1", peers);
  expect(nets["obs-net-i1"]).toBeUndefined();
});

test("remove leaves a network alone while a non-peer container is attached", async () => {
  await ensureInstanceNetwork(docker, "obs-net", "i1", peers);
  nets["obs-net-i1"]!.Containers["obs-instance-i1"] = {};
  await removeInstanceNetwork(docker, "obs-net-i1", peers);
  expect(nets["obs-net-i1"]).toBeDefined();
  expect(calls.filter((c) => c.startsWith("disconnect"))).toEqual([]);
});

test("remove tolerates a peer that is already disconnected", async () => {
  await ensureInstanceNetwork(docker, "obs-net", "i1", peers);
  const racy = { ...docker, listContainers: async () => [{ Id: "mgr", Names: ["/mgr"] }, { Id: "gone", Names: ["/net"] }] };
  delete nets["obs-net-i1"]!.Containers.net;
  delete nets["obs-net-i1"]!.Containers.ingest;
  await removeInstanceNetwork(racy, "obs-net-i1", peers);
  expect(nets["obs-net-i1"]).toBeUndefined();
});

test("a network created concurrently (409) is reused", async () => {
  const racy = {
    ...docker,
    getNetwork: (n: string) => ({ ...docker.getNetwork(n), inspect: async () => { throw err(404); } }),
  };
  nets["obs-net-i1"] = { Labels: { [INSTANCE_NETWORK_LABEL]: "i1" }, Containers: {} };
  expect(await ensureInstanceNetwork(racy, "obs-net", "i1", peers)).toBe("obs-net-i1");
  expect(Object.keys(nets["obs-net-i1"]!.Containers).sort()).toEqual(["ingest", "mgr", "net"]);
});

test("rejoin connects a recreated peer to every instance network", async () => {
  await ensureInstanceNetwork(docker, "obs-net", "a", peers);
  await ensureInstanceNetwork(docker, "obs-net", "b", peers);
  existing.add("mgr2");
  await rejoinInstanceNetworks(docker, { manager: "mgr2", shared: [] });
  expect(nets["obs-net-a"]!.Containers.mgr2).toBeDefined();
  expect(nets["obs-net-b"]!.Containers.mgr2).toBeDefined();
});

test("remove ignores unknown networks and never touches unlabelled ones", async () => {
  await removeInstanceNetwork(docker, "obs-net-gone", peers);
  nets["obs-net"] = { Labels: {}, Containers: { mgr: {} } };
  await removeInstanceNetwork(docker, "obs-net", peers);
  expect(nets["obs-net"]).toBeDefined();
  expect(calls).toEqual([]);
});

test("remove failures are swallowed", async () => {
  nets["obs-net-i1"] = { Labels: { [INSTANCE_NETWORK_LABEL]: "i1" }, Containers: {} };
  const broken = { ...docker, getNetwork: (n: string) => ({ ...docker.getNetwork(n), remove: async () => { throw err(500); } }) };
  await removeInstanceNetwork(broken, "obs-net-i1", peers);
});

test("reconcile reconnects live instances and removes orphaned networks", async () => {
  await ensureInstanceNetwork(docker, "obs-net", "live", peers);
  await ensureInstanceNetwork(docker, "obs-net", "dead", peers);
  // The manager container was recreated: the new one is not on the network yet.
  const fresh = { manager: "mgr2", shared: peers.shared };
  existing.add("mgr2");
  // Docker drops a removed container's endpoints.
  existing.delete("mgr");
  for (const n of Object.values(nets)) delete n.Containers.mgr;

  await reconcileInstanceNetworks(docker, new Set(["live"]), fresh);

  expect(nets["obs-net-dead"]).toBeUndefined();
  expect(Object.keys(nets["obs-net-live"]!.Containers)).toContain("mgr2");
});

test("peersFromEnv parses the shared list and prefers OIM_CONTAINER_ID", () => {
  expect(peersFromEnv({ OIM_CONTAINER_ID: "abc", OBS_SHARED_CONTAINERS: " net, ingest ,," })).toEqual({
    manager: "abc",
    shared: ["net", "ingest"],
  });
  const fallback = peersFromEnv({});
  expect(fallback.shared).toEqual([]);
  expect(fallback.manager.length).toBeGreaterThan(0);
});
