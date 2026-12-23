import { type ObsCommand, ObsNotRunningError } from "@repo/obs-command";
import { obsSetSource, obsSwitchScene } from "@repo/workflows/catalog/obs";
import { z } from "zod";
import { defineHandler, StepError, type StepServices } from "../types";

const SceneListSchema = z.object({
  currentProgramSceneUuid: z.string().nullish(),
  scenes: z.array(z.object({ sceneName: z.string(), sceneUuid: z.string() })),
});
const SceneItemListSchema = z.object({
  sceneItems: z.array(z.object({ sceneItemId: z.number(), sourceName: z.string(), sceneItemEnabled: z.boolean() })),
});

const NOT_RUNNING = "Your Cloud OBS isn't running, so there was nothing to change.";
const UNREACHABLE = "Couldn't reach your Cloud OBS.";

/** One request to the streamer's OBS, its answer unread. A node that can't be reached is tried again, unless `once`. */
async function ask(services: StepServices, userId: string, command: ObsCommand, once = false): Promise<unknown> {
  let result: Awaited<ReturnType<StepServices["obs"]>>[number] | undefined;
  try {
    [result] = await services.obs(userId, [command]);
  } catch (cause) {
    if (cause instanceof ObsNotRunningError) throw cause;
    throw new StepError(UNREACHABLE, !once, { cause });
  }
  // Without a code OBS never answered: the connection dropped, or it took too long.
  if (!result?.ok && result?.code === undefined) throw new StepError(UNREACHABLE, !once, { cause: result?.error });
  if (!result.ok) throw new StepError("Your Cloud OBS didn't accept this.", false, { cause: result.error });
  return result.response;
}

/** The one with this name; without an exact match, the one that only differs in capitals or spaces around it. */
function byName<T>(list: readonly T[], nameOf: (item: T) => string, name: string): T | undefined {
  const plain = (text: string) => text.trim().toLowerCase();
  return list.find((item) => nameOf(item) === name) ?? list.find((item) => plain(nameOf(item)) === plain(name));
}

async function sceneList(services: StepServices, userId: string) {
  return SceneListSchema.parse(await ask(services, userId, { request: "GetSceneList" }));
}

export const switchSceneHandler = defineHandler(obsSwitchScene, async ({ config, ctx, services }) => {
  try {
    const { currentProgramSceneUuid, scenes } = await sceneList(services, ctx.userId);
    const scene = byName(scenes, (s) => s.sceneName, config.scene);
    if (!scene) return { skip: `Your Cloud OBS has no scene called "${config.scene}".` };
    if (scene.sceneUuid === currentProgramSceneUuid) return { ok: true, message: `Already on scene: ${scene.sceneName}` };
    await ask(services, ctx.userId, { request: "SetCurrentProgramScene", params: { sceneUuid: scene.sceneUuid } });
    return { ok: true, message: `Switched to scene: ${scene.sceneName}` };
  } catch (error) {
    if (error instanceof ObsNotRunningError) return { skip: NOT_RUNNING };
    throw error;
  }
});

export const setSourceHandler = defineHandler(obsSetSource, async ({ config, ctx, services }) => {
  try {
    const { currentProgramSceneUuid, scenes } = await sceneList(services, ctx.userId);
    const scene = config.scene ? byName(scenes, (s) => s.sceneName, config.scene) : scenes.find((s) => s.sceneUuid === currentProgramSceneUuid);
    if (!scene) return { skip: config.scene ? `Your Cloud OBS has no scene called "${config.scene}".` : "Your Cloud OBS has no scene on." };

    const { sceneUuid } = scene;
    const { sceneItems } = SceneItemListSchema.parse(await ask(services, ctx.userId, { request: "GetSceneItemList", params: { sceneUuid } }));
    const item = byName(sceneItems, (i) => i.sourceName, config.source);
    if (!item) return { skip: `Scene "${scene.sceneName}" has no source called "${config.source}".` };

    const sceneItemEnabled = config.action === "toggle" ? !item.sceneItemEnabled : config.action === "show";
    const command = { request: "SetSceneItemEnabled", params: { sceneUuid, sceneItemId: item.sceneItemId, sceneItemEnabled } };
    // A switch whose answer got lost may have happened: trying it again would switch it back.
    await ask(services, ctx.userId, command, config.action === "toggle");
    return { ok: true, message: `${sceneItemEnabled ? "Showed" : "Hid"} ${item.sourceName} in scene: ${scene.sceneName}` };
  } catch (error) {
    if (error instanceof ObsNotRunningError) return { skip: NOT_RUNNING };
    throw error;
  }
});
