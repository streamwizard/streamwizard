import { ALERTS_SCENE_NAME } from "@/lib/obs/obs-irl";

/**
 * Adds an alert widget to the "_alerts" scene and a clone of it to each scene
 * picked. Rejects when the widget itself can't be added; a scene that didn't
 * get its clone is returned, because everything else is in OBS by then.
 */
export async function addAlertSource({
  sourceName,
  url,
  scenes,
  addSource,
  addClone,
}: {
  sourceName: string;
  url: string;
  scenes: string[];
  addSource: (sceneName: string, inputName: string, url: string) => Promise<void>;
  addClone: (sceneName: string, inputName: string, sourceName: string) => Promise<void>;
}): Promise<{ failedScenes: string[] }> {
  await addSource(ALERTS_SCENE_NAME, sourceName, url);
  const failedScenes: string[] = [];
  // OBS keeps input names unique, so every clone carries its scene's name.
  // One at a time: each clone takes several requests, and the node drops a
  // connection's frames when too many come at once.
  for (const sceneName of scenes) {
    try {
      await addClone(sceneName, `${sourceName} clone (${sceneName})`, sourceName);
    } catch {
      failedScenes.push(sceneName);
    }
  }
  return { failedScenes };
}
