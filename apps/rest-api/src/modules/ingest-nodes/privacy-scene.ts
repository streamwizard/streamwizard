import { ObsCommandError, sendObsCommands, type ObsCommand } from "@repo/obs-command";
import { supabase } from "@repo/supabase";
import { getIngestSessionStateForNode } from "@repo/supabase/queries/ingest/node-sessions";
import { z } from "zod";
import { reportThrottled } from "@/lib/report-throttled";

// The backup path of the phone's privacy button: the phone can't reach its
// Cloud OBS itself, so it tells the ingest node over the stream, and the node
// asks us to switch.
//
// A node may do this one thing to a user's OBS: put a scene on air, for the
// owner of a session it opened itself. The owner comes from the session row and
// the OBS from the owner, never from the node. It needs no auto switcher, and
// the scene on air doesn't matter: privacy goes first.

/**
 * A session still counts this long after its end. A phone often drops right
 * after the tap: its session ends 5 s later, and the node goes on trying for
 * 30 s.
 */
const ENDED_GRACE_MS = 60_000;

/** Both commands together. Above the OBS node's own 5 s, and well inside the 15 s the ingest node waits. An object so tests can shorten it. */
export const privacyCall = { deadlineMs: 7_000 };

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
export async function switchToPrivacyScene(nodeId: string, sessionId: string, sceneUuid: string): Promise<PrivacySceneResult> {
  let userId: string | undefined;
  let result: PrivacySceneResult;
  try {
    const session = await getIngestSessionStateForNode(supabase, sessionId, nodeId);
    if (!session || (session.ended_at !== null && Date.now() - Date.parse(session.ended_at) > ENDED_GRACE_MS)) {
      result = "not_found";
    } else {
      userId = session.user_id;
      result = await putOnAir(userId, sceneUuid);
    }
  } catch (err) {
    // The node tries again every few seconds.
    reportThrottled(err, "ingest-nodes.privacy-scene", { nodeId, sessionId, userId });
    result = "failed";
  }
  console.log(`[ingest-nodes] privacy scene user=${userId ?? "-"} node=${nodeId} outcome=${result}`);
  return result;
}

const currentSceneSchema = z.object({ sceneUuid: z.string() });

async function putOnAir(userId: string, sceneUuid: string): Promise<PrivacySceneResult> {
  const deadline = Date.now() + privacyCall.deadlineMs;
  const send = async (command: ObsCommand) => {
    const [result] = await sendObsCommands(userId, [command], { deadlineMs: Math.max(1, deadline - Date.now()) });
    return result;
  };
  try {
    // Usually the phone got there first. Setting the same scene again during
    // the transition makes OBS leave out its scene event, and then the deck and
    // the website keep showing the old scene.
    const read = await send({ request: "GetCurrentProgramScene" });
    if (currentSceneSchema.safeParse(read?.response).data?.sceneUuid === sceneUuid) return "ok";

    const set = await send({ request: "SetCurrentProgramScene", params: { sceneUuid } });
    if (set?.ok) return "ok";
    if (set?.code === 600) return "unknown_scene";
    if (set?.error === "skipped") return "node_busy";
    // OBS may still do it, and doing it twice is harmless.
    return set?.error === "timeout" ? "obs_timeout" : "node_error";
  } catch (err) {
    if (!(err instanceof ObsCommandError)) throw err;
    console.warn(`[ingest-nodes] ${err.message}`);
    return err.reason === "request_not_allowed" ? "node_error" : err.reason;
  }
}
