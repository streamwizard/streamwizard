import { afterEach, describe, expect, test } from "bun:test";
import { fleetTargets, meshTargets, publicTargets } from "./probes";
import type { RegistryNode } from "./types";

const VARS = [
  "STREAMWIZARD_API_URL",
  "WS_SERVER_URL",
  "NEXT_PUBLIC_WS_SERVER_URL",
  "OVERLAY_URL",
  "NEXT_PUBLIC_OVERLAY_URL",
  "DISCORD_BOT_HEALTH_URL",
  "OBS_AUTO_SWITCHER_HEALTH_URL",
  "STREAMWIZARD_BOT_HEALTH_URL",
  "WEB_ADMIN_HEALTH_URL",
  "NETBIRD_URL",
] as const;
const before = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));

function setEnv(values: Partial<Record<(typeof VARS)[number], string>>) {
  for (const k of VARS) delete process.env[k];
  Object.assign(process.env, values);
}

afterEach(() => {
  for (const k of VARS) {
    if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  }
});

const ids = (env: "prod" | "staging" | "dev") => publicTargets(env).map((t) => t.id);

describe("publicTargets", () => {
  test("prod probes every web app on /api/health", () => {
    setEnv({});
    expect(publicTargets("prod")).toEqual([
      { id: "site", url: "https://streamwizard.org/api/health" },
      { id: "site:ready", url: "https://streamwizard.org/api/health/ready", saysReady: true },
      { id: "overlay", url: "https://overlay.streamwizard.org/api/health" },
      { id: "web-admin", url: "https://admin.streamwizard.org/api/health" },
      { id: "web-admin:ready", url: "https://admin.streamwizard.org/api/health/ready", saysReady: true },
    ]);
  });

  test("staging probes site and web-admin, and the overlay once its URL is set", () => {
    setEnv({});
    expect(ids("staging")).toEqual(["site", "site:ready", "web-admin", "web-admin:ready"]);
    setEnv({ OVERLAY_URL: "https://overlay-staging.example.org/" });
    expect(publicTargets("staging")).toEqual([
      { id: "site", url: "https://staging.streamwizard.org/api/health" },
      { id: "site:ready", url: "https://staging.streamwizard.org/api/health/ready", saysReady: true },
      { id: "overlay", url: "https://overlay-staging.example.org/api/health" },
      { id: "web-admin", url: "https://admin-staging.streamwizard.org/api/health" },
      { id: "web-admin:ready", url: "https://admin-staging.streamwizard.org/api/health/ready", saysReady: true },
    ]);
  });

  test("web-admin is asked on its internal address once that is set, and only once", () => {
    setEnv({ WEB_ADMIN_HEALTH_URL: "http://web-admin:3000/api/health" });
    for (const env of ["prod", "staging"] as const) {
      expect(publicTargets(env).filter((t) => t.id === "web-admin")).toEqual([{ id: "web-admin", url: "http://web-admin:3000/api/health" }]);
      expect(publicTargets(env).find((t) => t.id === "web-admin:ready")?.url).toBe("http://web-admin:3000/api/health/ready");
    }
    setEnv({ WEB_ADMIN_HEALTH_URL: "" });
    expect(publicTargets("staging").find((t) => t.id === "web-admin")?.url).toBe("https://admin-staging.streamwizard.org/api/health");
  });

  test("the overlay URL falls back to the NEXT_PUBLIC_ name the web apps use", () => {
    setEnv({ NEXT_PUBLIC_OVERLAY_URL: "https://o.example.org" });
    expect(publicTargets("staging").find((t) => t.id === "overlay")?.url).toBe("https://o.example.org/api/health");
  });

  test("bots are probed in every env once their health URL is set", () => {
    setEnv({
      DISCORD_BOT_HEALTH_URL: "http://discord-bot:3000/health",
      OBS_AUTO_SWITCHER_HEALTH_URL: "http://obs-auto-switcher:8080/health",
      STREAMWIZARD_BOT_HEALTH_URL: "http://streamwizard-bot:3000/health",
    });
    for (const env of ["prod", "staging", "dev"] as const) {
      expect(ids(env)).toEqual(expect.arrayContaining(["discord-bot", "obs-auto-switcher", "streamwizard-bot"]));
    }
    expect(publicTargets("dev").find((t) => t.id === "obs-auto-switcher")?.url).toBe("http://obs-auto-switcher:8080/health");
  });

  test("an unset or empty bot URL is skipped, not probed", () => {
    setEnv({ DISCORD_BOT_HEALTH_URL: "" });
    expect(ids("dev")).toEqual([]);
  });

  test("rest-api and ws-server keep their existing targets", () => {
    setEnv({ STREAMWIZARD_API_URL: "https://api.example.org/", WS_SERVER_URL: "wss://ws.example.org/ws" });
    expect(publicTargets("dev")).toEqual([
      { id: "rest-api", url: "https://api.example.org/health" },
      { id: "ws-server", url: "https://ws.example.org/health" },
    ]);
  });
});

describe("meshTargets", () => {
  test("nothing is probed without NETBIRD_URL", () => {
    setEnv({});
    expect(meshTargets()).toEqual([]);
  });

  test("the dashboard must load and /api/mcp must refuse an anonymous caller", () => {
    setEnv({ NETBIRD_URL: "https://mesh.example.org/" });
    expect(meshTargets()).toEqual([
      { id: "mesh:dashboard", url: "https://mesh.example.org/" },
      { id: "mesh:mcp", url: "https://mesh.example.org/api/mcp", expectStatus: 401 },
    ]);
  });
});

const fleetNode = (name: string, fields: Partial<RegistryNode>): RegistryNode => ({
  id: name,
  name,
  status: "linked",
  maintenance: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...fields,
});

describe("fleetTargets", () => {
  test("linked nodes are probed on /health without following redirects", () => {
    expect(
      fleetTargets({
        obsNodes: [fleetNode("gpu-1", { apiUrl: "http://100.64.0.10:3000/" })],
        ingestNodes: [fleetNode("ingest-1", { tailscaleIp: "100.64.0.20" })],
      }),
    ).toEqual([
      { id: "obs-node:gpu-1", url: "http://100.64.0.10:3000/health", redirect: "manual" },
      { id: "ingest-node:ingest-1", url: "http://100.64.0.20:8090/health", redirect: "manual" },
    ]);
  });

  test("an ingest node that reports its own health is not probed, the others are", () => {
    const registry = {
      obsNodes: [],
      ingestNodes: [fleetNode("ingest-1", { tailscaleIp: "100.64.0.20" }), fleetNode("ingest-2", { tailscaleIp: "100.64.0.21" })],
    };
    expect(fleetTargets(registry, new Set(["ingest-2"])).map((t) => t.id)).toEqual(["ingest-node:ingest-1"]);
  });

  test("nodes that are not linked, in maintenance or without an address are skipped", () => {
    expect(
      fleetTargets({
        obsNodes: [
          fleetNode("pending", { status: "pending", apiUrl: "http://100.64.0.11:3000" }),
          fleetNode("maintenance", { maintenance: true, apiUrl: "http://100.64.0.12:3000" }),
          fleetNode("no-address", { apiUrl: null }),
        ],
        ingestNodes: [fleetNode("no-ip", { tailscaleIp: null })],
      }),
    ).toEqual([]);
  });
});
