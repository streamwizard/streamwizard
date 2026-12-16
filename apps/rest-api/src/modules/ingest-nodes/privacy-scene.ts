import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getIngestSessionStateForNode } from "@repo/supabase/queries/ingest/ingest";
import { z } from "zod";
import { runObsCommands, type ObsCommandOutcome } from "@/modules/auto-switcher/obs-command";

// The privacy button's backup path (SWIRL-441): the phone can't reach its
// cloud OBS over obs-websocket, so it tells the ingest node over the stream,
// and the node asks us to switch. The user comes from the node's own session
// row, never from the node. One scene set (none when OBS is on it already), no scene guard: privacy wins from
// any scene. Works with the auto switcher off.

/**
 * How long after its end a session still takes the call: the phone often
 * drops right after the tap, the session ends 5 s later, and the node keeps
 * retrying for 30 s.
 */
export const PRIVACY_GRACE_MS = 60_000;

export type PrivacySceneResult =
  | "ok"
  | "not_found"
  | "failed"
  | "obs_not_running"
  | "unknown_scene"
  | "obs_unreachable"
  | "node_error"
  | "node_busy"
  | "node_timeout"
  | "obs_timeout";

/** POST /api/ingest-nodes/sessions/:id/privacy-scene */
export async function switchToPrivacyScene(nodeId: string, id: string, sceneUuid: string): Promise<PrivacySceneResult> {
  let userId: string | undefined;
  let result: PrivacySceneResult;
  try {
    const row = await getIngestSessionStateForNode(supabase, id, nodeId);
    if (row && (!row.ended_at || Date.now() - Date.parse(row.ended_at) <= PRIVACY_GRACE_MS)) userId = row.user_id;
    result = userId ? await run(userId, sceneUuid) : "not_found";
  } catch (err) {
    reportError(err, "ingest-nodes.privacy-scene", { node_id: nodeId });
    result = "failed";
  }
  console.log(`[ingest-nodes] privacy scene user=${userId ?? "-"} node=${nodeId} outcome=${result}`);
  return result;
}

const currentSceneSchema = z.object({ sceneUuid: z.string() });

type CommandError = Extract<ObsCommandOutcome, { ok: false }>["error"];
/** not_enabled comes back on switcher calls only. */
const failure = (error: CommandError): PrivacySceneResult => (error === "not_enabled" ? "failed" : error);

async function run(userId: string, sceneUuid: string): Promise<PrivacySceneResult> {
  // The phone's own switch usually got there first. Setting the same scene again while OBS is still in the
  // transition makes it skip its CurrentProgramSceneChanged event, so deck and website keep the old scene.
  // shortcut: a phone switch that lands just after our set still hides the event; dedupe in the node if it shows.
  const read = await runObsCommands(userId, [{ request: "GetCurrentProgramScene" }], { forSwitcher: false });
  if (!read.ok) return failure(read.error);
  const onAir = currentSceneSchema.safeParse(read.results[0]?.response);
  if (onAir.success && onAir.data.sceneUuid === sceneUuid) return "ok";

  const outcome = await runObsCommands(userId, [{ request: "SetCurrentProgramScene", params: { sceneUuid } }], {
    forSwitcher: false,
  });
  if (!outcome.ok) return failure(outcome.error);
  const [r] = outcome.results;
  if (r?.ok) return "ok";
  if (r?.code === 600) return "unknown_scene";
  // OBS did not answer in time; the switch may still land, and setting it again is harmless.
  if (r?.error === "timeout") return "obs_timeout";
  return "node_error";
}
