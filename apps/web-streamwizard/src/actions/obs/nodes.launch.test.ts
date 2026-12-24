import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as nodeTokens from "@repo/node-token";
import * as admin from "@repo/supabase/next/admin";
import * as instanceDetails from "@repo/supabase/queries/obs-nodes/instance-details";
import * as instances from "@repo/supabase/queries/obs-nodes/instances";
import * as subscriptions from "@repo/supabase/queries/subscriptions/subscriptions";
import * as scopes from "@repo/supabase/queries/twitch/scopes";
import * as twitchScopes from "@repo/schemas/twitch-scopes";
import * as auth from "@/lib/auth";
import * as tracking from "@/lib/tracking/track";

// Which node a new Cloud OBS starts on. The nodes are servers on loopback.

const USER = "0e0e0000-0000-4000-8000-000000000031";
const PLAN = { canAccess: true, canInteract: true, plan: { limits: { max_instances: 1 } } };

type FakeNode = { id: string; api_url: string; created: number; health: () => Response | Promise<Response>; stop: () => void };
function startNode(id: string): FakeNode {
  const node: FakeNode = { id, api_url: "", created: 0, health: () => Response.json({ ok: true }), stop: () => server.stop(true) };
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/health") return node.health();
      node.created++;
      return Response.json({ id: `on-${id}` });
    },
  });
  node.api_url = `http://127.0.0.1:${server.port}`;
  return node;
}

let oldest: FakeNode;
let next: FakeNode;

const signedIn = spyOn(auth, "tryAuthContext");
const access = spyOn(subscriptions, "getProductAccess");
const track = spyOn(tracking, "track");
const pick = spyOn(instances, "pickAvailableNode");
spyOn(admin, "createAdminClient").mockReturnValue({} as never);
const subscription = spyOn(subscriptions, "getUserActiveSubscriptionId");
const instanceCount = spyOn(instances, "countObsInstancesForUser");
const twitchScopesRead = spyOn(scopes, "getTwitchScopes");
const running = spyOn(instances, "getUserRunningInstance");
const latest = spyOn(instances, "getUserLatestInstance");
const nodeUrl = spyOn(instances, "getInstanceNodeApiUrl");
const passwordFields = spyOn(instanceDetails, "getInstanceObsWsPasswordFields");
spyOn(twitchScopes, "missingTwitchScopes").mockReturnValue([]);
const sign = spyOn(nodeTokens, "signNodeToken");
afterAll(() => mock.restore());

const {
  getInstanceNodeApiUrlAction,
  getInstanceObsWsPasswordAction,
  getMyLatestInstanceAction,
  getMyRunningInstanceAction,
  launchMyInstanceAction,
} = await import("./nodes");

afterEach(() => {
  oldest.stop();
  next.stop();
});
beforeEach(() => {
  oldest = startNode("oldest");
  next = startNode("next");
  signedIn.mockReset().mockResolvedValue({ user: { id: USER }, supabase: {} } as never);
  access.mockReset().mockResolvedValue(PLAN as never);
  subscription.mockReset().mockResolvedValue("sub-1");
  instanceCount.mockReset().mockResolvedValue(0);
  twitchScopesRead.mockReset().mockResolvedValue([]);
  for (const read of [running, latest, nodeUrl, passwordFields]) read.mockReset().mockResolvedValue(null);
  track.mockReset().mockResolvedValue(undefined);
  sign.mockReset().mockImplementation(async ({ nodeId }) => `token-for-${nodeId}`);
  // The query's own test covers room and maintenance; here every node has both.
  pick.mockReset().mockImplementation(async (_client, answers) => {
    for (const node of [oldest, next]) if (await answers(node.api_url)) return { id: node.id, api_url: node.api_url };
    return null;
  });
});

const launchedOn = async () => {
  const { data, error } = await launchMyInstanceAction();
  return error ?? data?.instance.id;
};

test("starts on the oldest node when it is up", async () => {
  expect(await launchedOn()).toBe("on-oldest");
  expect(next.created).toBe(0);
});

test.each<[string, () => Response]>([
  ["fails its own check", () => new Response("bad gateway", { status: 502 })],
  ["is something else", () => new Response("<html>")],
  ["sends us elsewhere", () => Response.redirect("https://example.org/")],
])("starts on the next node when the oldest one %s, and on the oldest again after that", async (_name, health) => {
  oldest.health = health;
  expect(await launchedOn()).toBe("on-next");
  expect(oldest.created).toBe(0);
  oldest.health = () => Response.json({ ok: true });
  expect(await launchedOn()).toBe("on-oldest");
});

test("starts on the next node when the oldest one is off, and says so when none is left", async () => {
  oldest.stop();
  expect(await launchedOn()).toBe("on-next");
  next.stop();
  expect(await launchedOn()).toBe("Every Cloud OBS server is full or offline right now. Try again in a few minutes.");
  expect(track.mock.calls.at(-1)?.slice(0, 2)).toEqual(["cloud_obs_launch_failed", { reason: "no_capacity" }]);
});

test("asks no node for a user without a plan", async () => {
  access.mockResolvedValue({ ...PLAN, canInteract: false } as never);
  expect(await launchedOn()).toBe("No active Cloud OBS subscription found.");
  expect(pick).not.toHaveBeenCalled();
});

// Someone who pays must not read "no subscription" or "no instance" when it was the read that failed.
const TIMEOUT = new Error("statement timeout");

test.each([
  ["the plan", () => access],
  ["the subscription", () => subscription],
  ["the Twitch scopes", () => twitchScopesRead],
  ["the number of instances", () => instanceCount],
  ["the nodes", () => pick],
] as const)("starts nothing when %s can't be read, and says it couldn't check", async (_name, read) => {
  (read() as ReturnType<typeof spyOn>).mockRejectedValue(TIMEOUT);
  expect(await launchedOn()).toStartWith("Couldn't start your Cloud OBS: we couldn't check");
  expect(oldest.created + next.created).toBe(0);
  expect(Object.fromEntries(track.mock.calls)).toEqual({
    cloud_obs_launch_failed: { reason: "check_failed" },
    action_failed: { area: "cloud_obs", error_code: "unknown" },
  });
});

const INSTANCE = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const lookups = [
  ["the running instance", getMyRunningInstanceAction, running],
  ["the latest instance", getMyLatestInstanceAction, latest],
  ["the node's address", () => getInstanceNodeApiUrlAction(INSTANCE), nodeUrl],
  ["the OBS password", () => getInstanceObsWsPasswordAction(INSTANCE), passwordFields],
] as const;

test.each(lookups)("%s: an error when it or the plan can't be read", async (_name, action, read) => {
  const failed = { data: null, error: "Couldn't load your Cloud OBS. Try again in a moment." };
  read.mockRejectedValue(TIMEOUT);
  expect(await action()).toEqual(failed);
  read.mockResolvedValue(null);
  access.mockRejectedValue(TIMEOUT);
  expect(await action()).toEqual(failed);
});

test("no running instance is an answer, not an error", async () => {
  expect(await getMyRunningInstanceAction()).toEqual({ data: null, error: null });
});
