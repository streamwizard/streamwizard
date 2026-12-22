import { type ObsCommandResult, sendObsCommands } from "@repo/obs-command";

export async function setScene(userId: string, sceneUuid: string): Promise<ObsCommandResult> {
  const [result] = await sendObsCommands(userId, [{ request: "SetCurrentProgramScene", params: { sceneUuid } }]);
  return result ?? { ok: false, error: "empty result" };
}

export async function stopStream(userId: string): Promise<ObsCommandResult> {
  const [result] = await sendObsCommands(userId, [{ request: "StopStream" }]);
  return result ?? { ok: false, error: "empty result" };
}

interface SceneItem {
  sceneItemId: number;
  sourceUuid?: string;
  sourceName?: string;
}

/**
 * Resolve a source (by uuid, falling back to name) to its scene-item id in
 * the given scene, then toggle it. Two round-trips; the monitor caches the
 * resolved id and calls setSceneItemEnabledById on the hot path.
 */
export async function resolveSceneItemId(
  userId: string,
  sceneUuid: string,
  sourceUuid: string | null,
  sourceName: string | null,
): Promise<number | null> {
  const [result] = await sendObsCommands(userId, [{ request: "GetSceneItemList", params: { sceneUuid } }]);
  if (!result?.ok) return null;
  const items = ((result.response as { sceneItems?: SceneItem[] })?.sceneItems ?? []) as SceneItem[];
  const match =
    (sourceUuid ? items.find((i) => i.sourceUuid === sourceUuid) : undefined) ??
    (sourceName ? items.find((i) => i.sourceName === sourceName) : undefined);
  return match?.sceneItemId ?? null;
}

export async function setSceneItemEnabledById(
  userId: string,
  sceneUuid: string,
  sceneItemId: number,
  enabled: boolean,
): Promise<ObsCommandResult> {
  const [result] = await sendObsCommands(userId, [
    { request: "SetSceneItemEnabled", params: { sceneUuid, sceneItemId, sceneItemEnabled: enabled } },
  ]);
  return result ?? { ok: false, error: "empty result" };
}
