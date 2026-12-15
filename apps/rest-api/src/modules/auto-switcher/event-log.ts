import { streamEventsLogger } from "@repo/logger";
import { supabase } from "@repo/supabase";
import { getTwitchUserIdByUserIdMaybe } from "@repo/supabase/queries/users/user";
import type { AutoSwitcherSwitchEntry } from "@repo/schemas/auto-switcher/auto-switcher";

// Copied from apps/obs-auto-switcher (SWIRL-486), which keeps its copy until
// phase 7. The metrics come from the switcher's transition instead of a raw
// ingest sample.

/** The sample a switch was decided on. drop_pct is what the switcher judged,
 *  raw loss_pct tells you afterwards whether the link was lossy but recovering. */
export interface SwitchMetricsSnapshot {
  kbps: number | null;
  rtt_ms: number | null;
  loss_pct: number | null;
  drop_pct: number | null;
  protocol: string | null;
}

// stream_events insert for a scene switch. The logger resolves the live
// stream_id + offset from broadcaster_live_status and skips (returns false)
// when the user isn't live on Twitch; this feeds the activity feed / VOD
// timeline. Failures are soft: they never fail the transition.
export async function logSwitchEvent(
  userId: string,
  entry: AutoSwitcherSwitchEntry,
  metrics: SwitchMetricsSnapshot | null,
): Promise<void> {
  try {
    const broadcasterId = await getTwitchUserIdByUserIdMaybe(supabase, userId);
    if (!broadcasterId) return;

    await streamEventsLogger.logStreamwizardEvent({
      broadcaster_id: broadcasterId,
      event_type: "obs.scene_switch",
      event_data: {
        from_scene: entry.from_scene,
        to_scene: entry.to_scene,
        reason: entry.reason,
        detail: entry.detail,
        session_id: entry.session_id,
        label: entry.label,
        metrics_snapshot: metrics,
      },
      metadata: { source: "obs-auto-switcher" },
    });
  } catch (err) {
    console.warn(`[auto-switcher] stream_events insert failed user=${userId}:`, (err as Error).message);
  }
}
