import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type { ObsCommand, ObsCommandResult } from "@repo/obs-command";
import { servicesWith } from "../twitch/test-kit";
import type { StepContext, StepServices } from "../types";
import { setSourceHandler, switchSceneHandler } from "./cloud-obs";

// The OBS steps with the real client, against a node on loopback.

const instances = await import("@repo/supabase/queries/obs-nodes/instances");
const keys = await import("@repo/supabase/queries/obs-nodes/node-api-keys");
const crypto = await import("@repo/supabase/crypto");
mock.module("@repo/supabase/crypto", () => ({ ...crypto, decryptToken: () => "command-key" }));
mock.module("@repo/supabase/queries/obs-nodes/node-api-keys", () => ({ ...keys, getNodeCommandKeyEncrypted: async () => ({}) }));
mock.module("@repo/supabase/queries/obs-nodes/instances", () => ({
  ...instances,
  getRunningInstanceWithNodeUrl: async () => ({ data: { id: runsOn, node_id: "node", apiUrl: `http://127.0.0.1:${node.port}` }, error: null }),
}));

const ANSWERS: Record<string, unknown> = {
  GetSceneList: { currentProgramSceneUuid: "live", scenes: [{ sceneName: "Live", sceneUuid: "live" }, { sceneName: "BRB", sceneUuid: "brb" }] },
  GetSceneItemList: { sceneItems: [{ sceneItemId: 4, sourceName: "Webcam", sceneItemEnabled: true, isGroup: null }] },
};
const DEADLINE_MS = 150;
const { resetInstanceCache, sendObsCommands } = await import("@repo/obs-command");
let node: ReturnType<typeof Bun.serve>;
let runsOn: string;
let got: { instance: string; request: string }[];
/** What the node does with a request instead of running it. */
let instead: (instance: string, request: string) => Response | Promise<Response> | undefined;

beforeAll(() => {
  node = Bun.serve({
    port: 0,
    async fetch(req) {
      const instance = new URL(req.url).pathname.split("/")[3]!;
      const { commands } = (await req.json()) as { commands: ObsCommand[] };
      const request = commands[0]!.request;
      got.push({ instance, request });
      const results: ObsCommandResult[] = commands.map((c) => ({ ok: true, response: ANSWERS[c.request] ?? {} }));
      return (await instead(instance, request)) ?? Response.json({ results });
    },
  });
});
afterAll(() => node.stop(true));
beforeEach(() => {
  resetInstanceCache();
  got = [];
  runsOn = "first";
  instead = () => undefined;
});

const services: StepServices = {
  ...servicesWith({}),
  obs: (userId, commands) => sendObsCommands(userId, commands, { deadlineMs: DEADLINE_MS }),
};
const step = { scope: { event: {}, steps: {} }, ctx: { userId: "33333333-3333-4333-8333-333333333333" } as StepContext, services };
const switchTo = (scene: string) => switchSceneHandler.run({ ...step, config: { scene } });
const setWebcam = (action: string) => setSourceHandler.run({ ...step, config: { source: "Webcam", action, scene: "" } });
const late = () => Bun.sleep(DEADLINE_MS * 3).then(() => new Response());

test("switches the scene on the node the user's OBS runs on", async () => {
  expect(await switchTo("BRB")).toEqual({ ok: true, message: "Switched to scene: BRB" });
  expect(got.map((g) => g.request)).toEqual(["GetSceneList", "SetCurrentProgramScene"]);
});

test("a node that takes too long is asked once, and the step may be tried again", async () => {
  instead = (_, request) => (request === "SetCurrentProgramScene" ? late() : undefined);
  await expect(switchTo("BRB")).rejects.toMatchObject({ retryable: true, cause: { reason: "node_timeout" } });
  expect(got.map((g) => g.request)).toEqual(["GetSceneList", "SetCurrentProgramScene"]);
});

test("a toggle that takes too long may have happened, so the step isn't tried again", async () => {
  instead = (_, request) => (request === "SetSceneItemEnabled" ? late() : undefined);
  await expect(setWebcam("toggle")).rejects.toMatchObject({ retryable: false, cause: { reason: "node_timeout" } });
  expect(got.filter((g) => g.request === "SetSceneItemEnabled")).toHaveLength(1);
});

test("follows OBS to another instance when the first one says it's gone", async () => {
  instead = (instance, request) => {
    if (instance === "second" || request !== "SetCurrentProgramScene") return undefined;
    runsOn = "second";
    return Response.json({ error: "not running" }, { status: 409 });
  };
  expect(await switchTo("BRB")).toEqual({ ok: true, message: "Switched to scene: BRB" });
  expect(got.at(-1)).toEqual({ instance: "second", request: "SetCurrentProgramScene" });
});
