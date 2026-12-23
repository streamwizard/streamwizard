import { describe, expect, test } from "bun:test";
import { type ObsCommand, type ObsCommandResult, ObsNotRunningError, ObsRequestNotAllowedError } from "@repo/obs-command";
import { servicesWith } from "../twitch/test-kit";
import type { StepContext } from "../types";
import { setSourceHandler, switchSceneHandler } from "./cloud-obs";

const ctx = { userId: "33333333-3333-4333-8333-333333333333" } as StepContext;
const scope = { event: {}, steps: {} };
const SCENES = { currentProgramSceneUuid: "live", scenes: [{ sceneName: "Live", sceneUuid: "live" }, { sceneName: "BRB", sceneUuid: "brb" }] };
const ITEMS = { sceneItems: [{ sceneItemId: 4, sourceName: "Webcam", sceneItemEnabled: true }] };

const NOT_READY = { ok: false, error: "OBS is not ready to perform the request.", code: 207 };

type Answer = Error | ObsCommandResult;

/**
 * A Cloud OBS with two scenes. `fail` throws on the request with that name, or
 * answers with that result (a list: one per request, then as usual). `answers`
 * replaces what a request gives back.
 */
function obs(fail?: { on: string; error: Answer | Answer[] }, answers: Record<string, unknown> = {}) {
  const sent: ObsCommand[] = [];
  const all: Record<string, unknown> = { GetSceneList: SCENES, GetSceneItemList: ITEMS, ...answers };
  const failures = fail && Array.isArray(fail.error) ? [...fail.error] : null;
  const services = {
    ...servicesWith({}),
    obs: async (_userId: string, commands: ObsCommand[]) =>
      commands.map((command) => {
        const failure = fail?.on === command.request ? (failures ? failures.shift() : (fail.error as Answer)) : undefined;
        if (failure instanceof Error) throw failure;
        if (failure && !failure.ok) return failure;
        sent.push(command);
        return { ok: true, response: all[command.request] ?? {} };
      }),
  };
  return { sent, services };
}

const item = (sceneItemId: number, sourceName: string, sceneItemEnabled: boolean, isGroup: boolean | null = null) => ({ sceneItemId, sourceName, sceneItemEnabled, isGroup });
/** The changes sent to OBS, without the rest. */
const changes = (h: ReturnType<typeof obs>) => h.sent.filter((c) => c.request === "SetSceneItemEnabled").map((c) => c.params);

const switchTo = (scene: string, h = obs()) => switchSceneHandler.run({ config: { scene }, scope, ctx, services: h.services });
const source = (config: Record<string, unknown>, h = obs()) =>
  setSourceHandler.run({ config: { source: "Webcam", action: "show", scene: "", ...config }, scope, ctx, services: h.services });

describe("switch scene", () => {
  test("finds the scene by name, capitals don't matter", async () => {
    const h = obs();
    expect(await switchTo("brb", h)).toEqual({ ok: true, message: "Switched to scene: BRB" });
    expect(h.sent.at(-1)).toEqual({ request: "SetCurrentProgramScene", params: { sceneUuid: "brb" } });
  });

  test("leaves the scene that's on alone, and skips one that isn't there", async () => {
    const h = obs();
    expect(await switchTo("Live", h)).toEqual({ ok: true, message: "Already on scene: Live" });
    expect(await switchTo("Gone", h)).toEqual({ skip: 'Your Cloud OBS has no scene called "Gone".' });
    expect(h.sent.map((c) => c.request)).toEqual(["GetSceneList", "GetSceneList"]);
  });

  test("skips when Cloud OBS isn't running and tries again when it can't be reached", async () => {
    expect(await switchTo("BRB", obs({ on: "GetSceneList", error: new ObsNotRunningError() }))).toHaveProperty("skip");
    await expect(switchTo("BRB", obs({ on: "GetSceneList", error: new Error("HTTP 502") }))).rejects.toMatchObject({ retryable: true, userMessage: "Couldn't reach your Cloud OBS." });
  });

  test("OBS that went away without an answer counts as unreachable, a refusal doesn't", async () => {
    const on = "SetCurrentProgramScene";
    await expect(switchTo("BRB", obs({ on, error: { ok: false, error: "timeout" } }))).rejects.toMatchObject({ retryable: true, userMessage: "Couldn't reach your Cloud OBS." });
    await expect(switchTo("BRB", obs({ on, error: { ok: false, error: "gone", code: 600 } }))).rejects.toMatchObject({ retryable: false, userMessage: "Your Cloud OBS didn't accept this." });
  });
});

/** Put off for half a minute, not failed: a big collection takes longer to load than a step is tried for. */
const WAITS = { retryAt: expect.any(Date), reason: "Your Cloud OBS was still loading." };

test("OBS that is still loading is waited for", async () => {
  for (const on of ["GetSceneList", "SetCurrentProgramScene"]) {
    expect(await switchTo("BRB", obs({ on, error: NOT_READY }))).toEqual(WAITS);
  }
});

describe("show or hide a source", () => {
  test("in the scene that's on, or the one picked", async () => {
    const h = obs();
    expect(await source({ action: "hide" }, h)).toEqual({ ok: true, message: "Hid Webcam in scene: Live" });
    expect(h.sent.at(-1)).toEqual({ request: "SetSceneItemEnabled", params: { sceneUuid: "live", sceneItemId: 4, sceneItemEnabled: false } });
    await source({ scene: "BRB" }, h);
    expect(h.sent.at(-1)?.params).toMatchObject({ sceneUuid: "brb", sceneItemEnabled: true });
    expect(await source({ source: "Logo" })).toEqual({ skip: 'Scene "Live" has no source called "Logo".' });
  });

  test("a switch turns around what it is now, and isn't tried twice", async () => {
    const h = obs();
    await source({ action: "toggle" }, h);
    expect(h.sent.at(-1)?.params).toMatchObject({ sceneItemEnabled: false });
    const lost = { on: "SetSceneItemEnabled", error: new Error("timeout") };
    await expect(source({ action: "toggle" }, obs(lost))).rejects.toMatchObject({ retryable: false });
    await expect(source({ action: "hide" }, obs(lost))).rejects.toMatchObject({ retryable: true });
  });

  test("looks inside groups, and changes the item there", async () => {
    const answers = {
      GetSceneItemList: { sceneItems: [item(1, "Overlay", true, true), item(2, "Webcam", true)] },
      GetGroupSceneItemList: { sceneItems: [item(7, "Logo", false)] },
    };
    const h = obs(undefined, answers);
    expect(await source({ source: "Logo" }, h)).toEqual({ ok: true, message: "Showed Logo in scene: Live" });
    expect(h.sent.find((c) => c.request === "GetGroupSceneItemList")?.params).toEqual({ sceneName: "Overlay" });
    expect(changes(h)).toEqual([{ sceneName: "Overlay", sceneItemId: 7, sceneItemEnabled: true }]);
  });

  test("a node that can't look inside groups yet only finds what is outside them", async () => {
    const answers = { GetSceneItemList: { sceneItems: [item(1, "Overlay", true, true), item(2, "Webcam", true)] } };
    const older = () => obs({ on: "GetGroupSceneItemList", error: new ObsRequestNotAllowedError() }, answers);
    expect(await source({ source: "Logo" }, older())).toEqual({ skip: 'Scene "Live" has no source called "Logo".' });
    expect(await source({ action: "hide" }, older())).toEqual({ ok: true, message: "Hid Webcam in scene: Live" });
  });

  test("changes a source everywhere it is in the scene, a switch goes by the first", async () => {
    const answers = {
      GetSceneItemList: { sceneItems: [item(1, "Webcam", false), item(2, "webcam", true), item(3, "Webcam", true), item(4, "Overlay", true, true)] },
      GetGroupSceneItemList: { sceneItems: [item(5, "Webcam", true)] },
    };
    const all = (sceneItemEnabled: boolean) => [
      { sceneUuid: "live", sceneItemId: 1, sceneItemEnabled },
      { sceneUuid: "live", sceneItemId: 3, sceneItemEnabled },
      { sceneName: "Overlay", sceneItemId: 5, sceneItemEnabled },
    ];
    const hide = obs(undefined, answers);
    await source({ action: "hide" }, hide);
    expect(changes(hide)).toEqual(all(false));
    const toggle = obs(undefined, answers);
    await source({ action: "toggle" }, toggle);
    expect(changes(toggle)).toEqual(all(true));
  });

  test("sends no more requests at once than the node takes", async () => {
    const h = obs(undefined, { GetSceneItemList: { sceneItems: Array.from({ length: 12 }, (_, i) => item(i, "Webcam", true)) } });
    const sizes: number[] = [];
    const send = h.services.obs;
    h.services.obs = (userId, commands) => {
      sizes.push(commands.length);
      return send(userId, commands);
    };
    await source({ action: "hide" }, h);
    expect(sizes).toEqual([1, 1, 10, 2]);
  });

  test("a switch while OBS is loading is only tried again when nothing changed yet", async () => {
    const answers = { GetSceneItemList: { sceneItems: [item(1, "Webcam", true), item(2, "Webcam", true)] } };
    const attempt = (action: string, error: ObsCommandResult[]) => source({ action }, obs({ on: "SetSceneItemEnabled", error }, answers));
    const lost = { ok: false, error: "timeout" };
    expect(await attempt("toggle", [NOT_READY, NOT_READY])).toEqual(WAITS);
    await expect(attempt("toggle", [{ ok: true }, NOT_READY])).rejects.toMatchObject({ retryable: false });
    await expect(attempt("toggle", [NOT_READY, lost])).rejects.toMatchObject({ retryable: false });
    expect(await attempt("hide", [{ ok: true }, NOT_READY])).toEqual(WAITS);
  });
});
