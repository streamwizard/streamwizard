import { MAX_COMMANDS, type ObsCommand, type ObsCommandResult, ObsNotRunningError, ObsRequestNotAllowedError } from "@repo/obs-command";
import { obsSetSource, obsSwitchScene } from "@repo/workflows/catalog/obs";
import { z } from "zod";
import { defineHandler, StepError, type StepResult, type StepServices } from "../types";

const SceneListSchema = z.object({
  currentProgramSceneUuid: z.string().nullish(),
  scenes: z.array(z.object({ sceneName: z.string(), sceneUuid: z.string() })),
});
const SceneItemListSchema = z.object({
  sceneItems: z.array(z.object({ sceneItemId: z.number(), sourceName: z.string(), sceneItemEnabled: z.boolean(), isGroup: z.boolean().nullish() })),
});

const NOT_RUNNING = "Your Cloud OBS isn't running, so there was nothing to change.";
const UNREACHABLE = "Couldn't reach your Cloud OBS.";
const LOADING = "Your Cloud OBS was still loading.";

/** obs-websocket's NotReady: OBS is loading, or changing its scene collection. */
const NOT_READY = 207;
/** A big scene collection takes a while to load, longer than a step is tried for. */
const LOADING_WAIT_MS = 30_000;

/** OBS is still loading and did nothing of what was asked. */
class ObsLoadingError extends Error {
  override name = "ObsLoadingError";
}

/** What the step does when OBS can't be asked now. Everything else fails it. */
function notNow(error: unknown): StepResult {
  if (error instanceof ObsNotRunningError) return { skip: NOT_RUNNING };
  if (error instanceof ObsLoadingError) return { retryAt: new Date(Date.now() + LOADING_WAIT_MS), reason: LOADING };
  throw error;
}

/**
 * Requests to the streamer's OBS, their answers unread. A node that can't be
 * reached is tried again, and an OBS that is still loading is waited for. With
 * `once`, only when it's certain that OBS did none of them.
 */
async function ask(services: StepServices, userId: string, commands: ObsCommand[], once = false): Promise<unknown[]> {
  const results: ObsCommandResult[] = [];
  try {
    for (let i = 0; i < commands.length; i += MAX_COMMANDS) {
      results.push(...(await services.obs(userId, commands.slice(i, i + MAX_COMMANDS))));
    }
  } catch (cause) {
    if (cause instanceof ObsNotRunningError) throw cause;
    throw new StepError(UNREACHABLE, !once, { cause });
  }
  const failed = results.find((r) => !r.ok);
  if (!failed) return results.map((r) => r.response);
  // Without a code OBS never answered: the connection dropped, or it took too long.
  if (failed.code === undefined) throw new StepError(UNREACHABLE, !once, { cause: failed.error });
  if (failed.code === NOT_READY) {
    const nothingDone = results.every((r) => !r.ok && r.code !== undefined);
    if (!once || nothingDone) throw new ObsLoadingError(failed.error);
    throw new StepError(LOADING, false, { cause: failed.error });
  }
  throw new StepError("Your Cloud OBS didn't accept this.", false, { cause: failed.error });
}

/** The one with this name; without an exact match, the one that only differs in capitals or spaces around it. */
function byName<T>(list: readonly T[], nameOf: (item: T) => string, name: string): T | undefined {
  const plain = (text: string) => text.trim().toLowerCase();
  return list.find((item) => nameOf(item) === name) ?? list.find((item) => plain(nameOf(item)) === plain(name));
}

async function sceneList(services: StepServices, userId: string) {
  const [answer] = await ask(services, userId, [{ request: "GetSceneList" }]);
  return SceneListSchema.parse(answer);
}

/** Every item of a scene and of the groups in it. `parent` is how OBS wants the scene or group named to change the item. */
async function itemsIn(services: StepServices, userId: string, sceneUuid: string) {
  const [answer] = await ask(services, userId, [{ request: "GetSceneItemList", params: { sceneUuid } }]);
  const { sceneItems } = SceneItemListSchema.parse(answer);
  const parents = sceneItems.filter((i) => i.isGroup).map((i) => ({ sceneName: i.sourceName }));
  const groups = await ask(
    services,
    userId,
    parents.map((params) => ({ request: "GetGroupSceneItemList", params })),
  ).catch((error) => {
    // An older node can't look inside groups yet: what is in them stays out.
    if (error instanceof StepError && error.cause instanceof ObsRequestNotAllowedError) return [];
    throw error;
  });
  return [
    ...sceneItems.map((item) => ({ ...item, parent: { sceneUuid } })),
    ...groups.flatMap((group, i) => SceneItemListSchema.parse(group).sceneItems.map((item) => ({ ...item, parent: parents[i] }))),
  ];
}

export const switchSceneHandler = defineHandler(obsSwitchScene, async ({ config, ctx, services }) => {
  try {
    const { currentProgramSceneUuid, scenes } = await sceneList(services, ctx.userId);
    const scene = byName(scenes, (s) => s.sceneName, config.scene);
    if (!scene) return { skip: `Your Cloud OBS has no scene called "${config.scene}".` };
    if (scene.sceneUuid === currentProgramSceneUuid) return { ok: true, message: `Already on scene: ${scene.sceneName}` };
    await ask(services, ctx.userId, [{ request: "SetCurrentProgramScene", params: { sceneUuid: scene.sceneUuid } }]);
    return { ok: true, message: `Switched to scene: ${scene.sceneName}` };
  } catch (error) {
    return notNow(error);
  }
});

export const setSourceHandler = defineHandler(obsSetSource, async ({ config, ctx, services }) => {
  try {
    const { currentProgramSceneUuid, scenes } = await sceneList(services, ctx.userId);
    const scene = config.scene ? byName(scenes, (s) => s.sceneName, config.scene) : scenes.find((s) => s.sceneUuid === currentProgramSceneUuid);
    if (!scene) return { skip: config.scene ? `Your Cloud OBS has no scene called "${config.scene}".` : "Your Cloud OBS has no scene on." };

    const items = await itemsIn(services, ctx.userId, scene.sceneUuid);
    const item = byName(items, (i) => i.sourceName, config.source);
    if (!item) return { skip: `Scene "${scene.sceneName}" has no source called "${config.source}".` };

    // The same source can be in a scene more than once. All of them end up the same, a switch goes by the first.
    const sceneItemEnabled = config.action === "toggle" ? !item.sceneItemEnabled : config.action === "show";
    const commands = items
      .filter((i) => i.sourceName === item.sourceName)
      .map((i): ObsCommand => ({ request: "SetSceneItemEnabled", params: { ...i.parent, sceneItemId: i.sceneItemId, sceneItemEnabled } }));
    // A switch whose answer got lost may have happened: trying it again would switch it back.
    await ask(services, ctx.userId, commands, config.action === "toggle");
    return { ok: true, message: `${sceneItemEnabled ? "Showed" : "Hid"} ${item.sourceName} in scene: ${scene.sceneName}` };
  } catch (error) {
    return notNow(error);
  }
});
