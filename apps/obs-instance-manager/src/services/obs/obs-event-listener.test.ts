import { test, expect, mock, beforeEach, afterAll } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Import-time env requirements of the transitive module graph
// (node/streamwizard-api clients validate on import).
process.env.NODE_ID ??= "test-node";
process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";
process.env.S3_ENDPOINT ??= "http://127.0.0.1:1";
const CONFIG_BASE = await mkdtemp(join(tmpdir(), "obs-listener-"));
process.env.OBS_CONFIG_BASE = CONFIG_BASE;
afterAll(() => rm(CONFIG_BASE, { recursive: true, force: true }));

// --- fake obs-websocket -----------------------------------------------------
// One fake per connect() call, mirroring the real client: connect() resolves or
// rejects, call() answers GetCurrentProgramScene, and tests drive events by
// hand to simulate OBS switching scenes or the socket dropping.
type Listener = (payload?: unknown) => void;

class FakeObs {
  static instances: FakeObs[] = [];
  static connectBehaviour: "ok" | "fail" = "ok";
  static currentScene = { sceneName: "Live", sceneUuid: "uuid-live" };
  static video: Record<string, number> = {};

  listeners = new Map<string, Listener[]>();
  connected = false;
  disconnected = false;
  connectUrl: string | null = null;
  connectOptions: { eventSubscriptions?: number } | null = null;

  constructor() {
    FakeObs.instances.push(this);
  }

  on(event: string, cb: Listener): void {
    const existing = this.listeners.get(event) ?? [];
    existing.push(cb);
    this.listeners.set(event, existing);
  }

  removeAllListeners(): void {
    this.listeners.clear();
  }

  emit(event: string, payload?: unknown): void {
    for (const cb of this.listeners.get(event) ?? []) cb(payload);
  }

  connectPassword: string | undefined;
  quiet = false;

  async connect(url: string, password?: string, options?: { eventSubscriptions?: number }): Promise<void> {
    this.connectUrl = url;
    this.connectPassword = password;
    this.connectOptions = options ?? null;
    if (FakeObs.connectBehaviour === "fail") throw new Error("connection refused");
    this.connected = true;
  }

  async call(request: string, data?: Record<string, number>): Promise<unknown> {
    if (this.quiet) return new Promise(() => {});
    if (request === "GetCurrentProgramScene") return FakeObs.currentScene;
    if (request === "GetVideoSettings") return FakeObs.video;
    if (request === "GetStreamStatus") return { outputActive: false };
    if (request === "SetVideoSettings") return void (FakeObs.video = data!);
    throw new Error(`unexpected request ${request}`);
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;
    this.connected = false;
  }
}

mock.module("obs-websocket-js", () => ({
  default: FakeObs,
  EventSubscription: { Scenes: 4, Vendors: 512 },
}));

// OutputStats points end up here instead of InfluxDB.
const influxPoints: Array<{ toLineProtocol: () => string | undefined }> = [];
mock.module("@/clients/influx", () => ({
  pushPoint: (point: { toLineProtocol: () => string | undefined }) => influxPoints.push(point),
  closeInflux: async () => {},
}));

// --- other collaborators ----------------------------------------------------
const broadcasts: Array<{ instanceId: string; sceneName: string; sceneUuid: string }> = [];
mock.module("@/clients/streamwizard-api/events", () => ({
  broadcastSceneChanged: (instanceId: string, sceneName: string, sceneUuid: string) => {
    broadcasts.push({ instanceId, sceneName, sceneUuid });
  },
  broadcastLifecycle: () => {},
}));

let nodeInstances: unknown[] = [];
const unused = () => {
  throw new Error("not stubbed");
};
mock.module("@/clients/streamwizard-api/instance-list", () => ({ listNodeInstances: async () => nodeInstances }));
mock.module("@/clients/streamwizard-api/instances", () => ({
  getInstanceByIdAdmin: unused,
  listUserInstances: unused,
  getInstanceById: unused,
  insertInstance: unused,
  updateInstance: unused,
  updateInstanceByContainerId: unused,
  deleteInstance: unused,
  countActiveInstances: unused,
  listUnentitledInstanceIds: unused,
}));
mock.module("@/clients/streamwizard-api/users", () => ({
  isAdmin: unused,
  canInteractCloudObs: unused,
  getStreamKey: unused,
}));
mock.module("@/clients/streamwizard-api/nodes", () => ({
  getNode: unused,
  postReconcileReport: unused,
}));
mock.module("@/clients/streamwizard-api/subscriptions", () => ({
  getSubscriptionLimits: unused,
}));

// Only instanceTarget/OBS_WS_PORT_INTERNAL are used, and importing the real
// module would construct a dockerode client against /var/run/docker.sock.
mock.module("@/clients/docker", () => ({
  instanceTarget: (containerName: string, port: number) => `${containerName}:${port}`,
  OBS_WS_PORT_INTERNAL: 4455,
}));

// rest-api decrypts the password; the listener reads it per connect attempt.
let obsWsPassword: string | null = "secret";
let secretsError: Error | null = null;
mock.module("@/services/cache/instance-secrets-cache", () => ({
  getInstanceSecrets: async () => {
    if (secretsError) throw secretsError;
    return { obs_ws_password: obsWsPassword, vnc_password: "vnc" };
  },
}));

const { attachInstance, attachedInstanceIds, detachInstance, detachAll, syncInstances } = await import(
  "./obs-event-listener"
);

function makeInstance(overrides: Record<string, unknown> = {}) {
  return {
    id: "inst-1",
    user_id: "user-1",
    container_name: "obs-instance-inst-1",
    container_id: "container-1",
    status: "running",
    ...overrides,
  } as never;
}

// connect() runs in the background; let its microtasks settle.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  detachAll();
  FakeObs.instances = [];
  FakeObs.connectBehaviour = "ok";
  FakeObs.currentScene = { sceneName: "Live", sceneUuid: "uuid-live" };
  broadcasts.length = 0;
  influxPoints.length = 0;
  nodeInstances = [];
  obsWsPassword = "secret";
  secretsError = null;
});

test("attach connects to the instance container and seeds the current scene", async () => {
  attachInstance(makeInstance());
  await settle();

  expect(FakeObs.instances.length).toBe(1);
  expect(FakeObs.instances[0]!.connectUrl).toBe("ws://obs-instance-inst-1:4455");
  expect(broadcasts).toEqual([
    { instanceId: "inst-1", sceneName: "Live", sceneUuid: "uuid-live" },
  ]);
});

test("attach is idempotent", async () => {
  attachInstance(makeInstance());
  attachInstance(makeInstance());
  await settle();

  expect(FakeObs.instances.length).toBe(1);
  expect(attachedInstanceIds()).toEqual(["inst-1"]);
});

test("attaches regardless of the DB status, since the docker start event beats the status write", async () => {
  attachInstance(makeInstance({ status: "starting" }));
  await settle();

  expect(attachedInstanceIds()).toEqual(["inst-1"]);
});

test("connects with the password from rest-api", async () => {
  attachInstance(makeInstance());
  await settle();

  expect(FakeObs.instances[0]!.connectPassword).toBe("secret");
});

test("skips an instance with no stored websocket password", async () => {
  obsWsPassword = null;
  attachInstance(makeInstance());
  await settle();

  expect(FakeObs.instances.length).toBe(0);
  expect(attachedInstanceIds()).toEqual([]);
});

test("a failed password lookup keeps the session and retries instead of throwing", async () => {
  secretsError = new Error("Request failed with status code 503");
  attachInstance(makeInstance());
  await settle();

  expect(FakeObs.instances.length).toBe(0);
  expect(attachedInstanceIds()).toEqual(["inst-1"]);
});

test("broadcasts scene changes and dedupes a repeat of the same uuid", async () => {
  attachInstance(makeInstance());
  await settle();
  broadcasts.length = 0;

  const obs = FakeObs.instances[0]!;
  obs.emit("CurrentProgramSceneChanged", { sceneName: "BRB", sceneUuid: "uuid-brb" });
  obs.emit("CurrentProgramSceneChanged", { sceneName: "BRB", sceneUuid: "uuid-brb" });
  obs.emit("CurrentProgramSceneChanged", { sceneName: "Live", sceneUuid: "uuid-live" });

  expect(broadcasts.map((b) => b.sceneName)).toEqual(["BRB", "Live"]);
});

test("a dropped connection reconnects and re-emits the current scene", async () => {
  attachInstance(makeInstance());
  await settle();
  broadcasts.length = 0;

  // Same scene as before the drop: it must still be broadcast, because an
  // overlay that reloaded while we were disconnected has nothing rendered.
  FakeObs.instances[0]!.emit("ConnectionClosed");
  await new Promise((resolve) => setTimeout(resolve, 2_100));

  expect(FakeObs.instances.length).toBe(2);
  expect(broadcasts.map((b) => b.sceneUuid)).toEqual(["uuid-live"]);
}, 10_000);

test("a failed connect schedules a retry instead of throwing", async () => {
  FakeObs.connectBehaviour = "fail";
  attachInstance(makeInstance());
  await settle();

  expect(FakeObs.instances.length).toBe(1);
  expect(broadcasts).toEqual([]);
  // Still attached -- the retry loop owns it.
  expect(attachedInstanceIds()).toEqual(["inst-1"]);

  FakeObs.connectBehaviour = "ok";
  await new Promise((resolve) => setTimeout(resolve, 2_100));

  expect(FakeObs.instances.length).toBe(2);
  expect(broadcasts.map((b) => b.sceneUuid)).toEqual(["uuid-live"]);
}, 10_000);

test("detach stops the retry loop", async () => {
  FakeObs.connectBehaviour = "fail";
  attachInstance(makeInstance());
  await settle();

  detachInstance("inst-1");
  expect(attachedInstanceIds()).toEqual([]);

  FakeObs.connectBehaviour = "ok";
  await new Promise((resolve) => setTimeout(resolve, 2_100));

  expect(FakeObs.instances.length).toBe(1);
  expect(broadcasts).toEqual([]);
}, 10_000);

test("detach is idempotent and closes the socket", async () => {
  attachInstance(makeInstance());
  await settle();
  const obs = FakeObs.instances[0]!;

  detachInstance("inst-1");
  detachInstance("inst-1");

  expect(obs.disconnected).toBe(true);
  expect(attachedInstanceIds()).toEqual([]);
});

test("sync attaches running instances and detaches ones that left running", async () => {
  nodeInstances = [makeInstance(), makeInstance({ id: "inst-2", container_name: "obs-instance-inst-2" })];
  await syncInstances();
  await settle();

  expect(attachedInstanceIds().sort()).toEqual(["inst-1", "inst-2"]);

  nodeInstances = [makeInstance({ id: "inst-2", container_name: "obs-instance-inst-2" })];
  await syncInstances();

  expect(attachedInstanceIds()).toEqual(["inst-2"]);
}, 10_000);

test("sync ignores instances that are not running or have no container", async () => {
  nodeInstances = [
    makeInstance({ id: "inst-stopped", status: "stopped" }),
    makeInstance({ id: "inst-no-container", container_id: null }),
  ];
  await syncInstances();
  await settle();

  expect(attachedInstanceIds()).toEqual([]);
});

test("subscribes to scene and vendor events", async () => {
  attachInstance(makeInstance());
  await settle();

  expect(FakeObs.instances[0]!.connectOptions?.eventSubscriptions).toBe(4 | 512);
});

test("persists the stats plugin's OutputStats events as obs_output", async () => {
  attachInstance(makeInstance());
  await settle();
  const obs = FakeObs.instances[0]!;

  obs.emit("VendorEvent", {
    vendorName: "streamwizard-stats",
    eventType: "OutputStats",
    eventData: { streaming: { active: true, kbps: 6000, droppedFrames: 2, congestion: 0.1 } },
  });
  // The first event opens a 10s window; detaching flushes it.
  detachInstance("inst-1");

  expect(influxPoints).toHaveLength(1);
  const line = influxPoints[0]!.toLineProtocol()!;
  expect(line.startsWith("obs_output,instance_id=inst-1,node_id=test-node,user_id=user-1 ")).toBe(true);
  expect(line).toContain("dropped_frames=2i");
  expect(line).toContain("kbps=6000");
});

test("ignores other vendors and the plugin's SourceStats event", async () => {
  attachInstance(makeInstance());
  await settle();
  const obs = FakeObs.instances[0]!;

  obs.emit("VendorEvent", { vendorName: "some-other-plugin", eventType: "OutputStats", eventData: { render: { activeFps: 60 } } });
  obs.emit("VendorEvent", { vendorName: "streamwizard-stats", eventType: "SourceStats", eventData: { frameTime: 16.67, sources: [] } });
  detachInstance("inst-1");

  expect(influxPoints).toHaveLength(0);
});

test("the resync puts video settings back that were raised since the start", async () => {
  const plan = { baseWidth: 1280, baseHeight: 720, outputWidth: 1280, outputHeight: 720, fpsNumerator: 30, fpsDenominator: 1 };
  await mkdir(join(CONFIG_BASE, "inst-1"));
  nodeInstances = [makeInstance()];
  FakeObs.video = plan;
  attachInstance(makeInstance(), { justStarted: true });
  await settle();
  await syncInstances(); // the plan's settings are kept by now

  FakeObs.video = { ...plan, fpsNumerator: 60 };
  await syncInstances();
  expect(FakeObs.video).toEqual(plan);
});

test("an OBS that doesn't answer the video check doesn't hold up the resync", async () => {
  await mkdir(join(CONFIG_BASE, "inst-quiet"));
  const quiet = makeInstance({ id: "inst-quiet", container_name: "obs-instance-inst-quiet" });
  nodeInstances = [quiet];
  attachInstance(quiet, { justStarted: true });
  await settle();
  FakeObs.instances[0]!.quiet = true;

  await syncInstances();
  expect(attachedInstanceIds()).toEqual(["inst-quiet"]);
}, 10_000);
