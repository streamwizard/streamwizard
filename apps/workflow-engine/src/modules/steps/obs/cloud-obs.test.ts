import { describe, expect, test } from "bun:test";
import { type ObsCommand, type ObsCommandResult, ObsNotRunningError } from "@repo/obs-command";
import { servicesWith } from "../twitch/test-kit";
import type { StepContext } from "../types";
import { setSourceHandler, switchSceneHandler } from "./cloud-obs";

const ctx = { userId: "33333333-3333-4333-8333-333333333333" } as StepContext;
const scope = { event: {}, steps: {} };
const SCENES = { currentProgramSceneUuid: "live", scenes: [{ sceneName: "Live", sceneUuid: "live" }, { sceneName: "BRB", sceneUuid: "brb" }] };
const ITEMS = { sceneItems: [{ sceneItemId: 4, sourceName: "Webcam", sceneItemEnabled: true }] };

/** A Cloud OBS with two scenes. `fail` throws on the request with that name, or answers with that result. */
function obs(fail?: { on: string; error: Error | ObsCommandResult }) {
  const sent: ObsCommand[] = [];
  const services = {
    ...servicesWith({}),
    obs: async (_userId: string, commands: ObsCommand[]) => {
      const command = commands[0] as ObsCommand;
      if (fail?.on === command.request) {
        if (fail.error instanceof Error) throw fail.error;
        return [fail.error];
      }
      sent.push(command);
      return [{ ok: true, response: { GetSceneList: SCENES, GetSceneItemList: ITEMS }[command.request] ?? {} }];
    },
  };
  return { sent, services };
}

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
});
