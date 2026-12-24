import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as nodeTokens from "@repo/node-token";
import * as admin from "@repo/supabase/next/admin";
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
spyOn(subscriptions, "getUserActiveSubscriptionId").mockResolvedValue("sub-1");
spyOn(instances, "countObsInstancesForUser").mockResolvedValue(0);
spyOn(scopes, "getTwitchScopes").mockResolvedValue([]);
spyOn(twitchScopes, "missingTwitchScopes").mockReturnValue([]);
const sign = spyOn(nodeTokens, "signNodeToken");
afterAll(() => mock.restore());

const { launchMyInstanceAction } = await import("./nodes");

afterEach(() => {
  oldest.stop();
  next.stop();
});
beforeEach(() => {
  oldest = startNode("oldest");
  next = startNode("next");
  signedIn.mockReset().mockResolvedValue({ user: { id: USER }, supabase: {} } as never);
  access.mockReset().mockResolvedValue(PLAN as never);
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
