// Resolution and frame rate belong to the plan (services/storage/
// obs-sync-policy.ts). OBS starts on the plan's profile, so what it reports
// right after a start is what the plan allows; that is kept next to the
// instance's config and goes when the instance stops. Settings raised above it
// in OBS are put back, but never during a stream: that one finishes as it is.
// Lower settings are the user's choice.
import { readFile, writeFile } from "node:fs/promises";
import type OBSWebSocket from "obs-websocket-js";
import type { OBSResponseTypes } from "obs-websocket-js";
import { planVideoFile } from "@/services/storage/obs-config/paths";

type VideoSettings = OBSResponseTypes["GetVideoSettings"];
export type PlanVideoStatus = "within plan" | "put back" | "raised while live";

/** Call it as soon as OBS answers after a start. A file that is already there stays. */
export async function rememberPlanVideo(obs: OBSWebSocket, instanceId: string): Promise<void> {
  const settings = await obs.call("GetVideoSettings");
  await writeFile(planVideoFile(instanceId), JSON.stringify(settings), { flag: "wx" }).catch(
    (err: NodeJS.ErrnoException) => {
      if (err.code !== "EEXIST") throw err;
    },
  );
}

const fps = (v: VideoSettings) => v.fpsNumerator / v.fpsDenominator;

// By number of pixels, so a vertical canvas of the same size is fine.
export function isRaised(now: VideoSettings, plan: VideoSettings): boolean {
  return (
    now.baseWidth * now.baseHeight > plan.baseWidth * plan.baseHeight ||
    now.outputWidth * now.outputHeight > plan.outputWidth * plan.outputHeight ||
    fps(now) > fps(plan)
  );
}

/** Does nothing for an instance whose plan settings weren't seen at its start. */
export async function checkPlanVideo(obs: OBSWebSocket, instanceId: string): Promise<PlanVideoStatus> {
  const saved = await readFile(planVideoFile(instanceId), "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  if (saved === null) return "within plan";
  const plan: VideoSettings = JSON.parse(saved);
  if (!isRaised(await obs.call("GetVideoSettings"), plan)) return "within plan";
  if ((await obs.call("GetStreamStatus")).outputActive) return "raised while live";
  // OBS itself refuses this while anything is being streamed or recorded.
  await obs.call("SetVideoSettings", plan);
  return "put back";
}
