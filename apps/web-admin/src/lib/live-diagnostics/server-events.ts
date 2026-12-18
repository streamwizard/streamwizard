import type { LiveApiErrorEvent, LiveObsInstanceEvent, LiveSwitchDecision } from "@repo/metrics";
import { redact } from "@repo/schemas/redact";
import type { LiveServerSideRows, SceneSwitchEventRow } from "@repo/supabase/queries/live/server-side";

// One time-ordered event list for the "Server side" section (SWIRL-498):
// sessions, connections and reconnects, feed state changes, scene switches
// (done, failed, skipped: the last two are problems), Cloud OBS crashes and failed API calls. Titles
// and details are redacted here, whatever the source did already.

export type ServerEventKind = "session" | "connection" | "feed" | "switch" | "obs" | "api";

export interface ServerEvent {
  timeMs: number;
  kind: ServerEventKind;
  title: string;
  detail: string | null;
  /** Something went wrong: shown with a warning badge (and its word), never colour alone. */
  problem: boolean;
  /** What happened, for counts and chart marks: "feed:down", "switch:skipped", "connection:reconnect", ... */
  tag: string;
  /** The live session it belongs to, when known. */
  sessionId: string | null;
}

/** Events sent to the page; counts and feed periods use them all. */
export const MAX_EVENTS = 1000;
// The ingest's FeedHealth (streamwizard-live crates/ingest/src/outage.rs): degraded and down are problems.
const OK_FEED_STATES = new Set(["live", "recovering"]);

export interface EventSources {
  rows: LiveServerSideRows | null;
  feed: { time: string; state: string }[] | null;
  decisions: LiveSwitchDecision[] | null;
  streamSwitches: SceneSwitchEventRow[] | null;
  obsEvents: LiveObsInstanceEvent[] | null;
  apiErrors: LiveApiErrorEvent[] | null;
}

const text = (v: unknown) => (typeof v === "string" && v ? v : null);
const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(", ") || null;
const scenes = (from: string | null, to: string | null) => `${from ?? "?"} to ${to ?? "?"}`;

/**
 * A skip because the user picked a scene themselves: the switcher's reason
 * "override", or its "why" (first in detail) "scene_guard" or "manual". Not a
 * problem. A skip for "hold" of auto_offline/auto_fallback still is.
 */
export const userSwitched = (d: Pick<LiveSwitchDecision, "reason" | "detail">) =>
  d.reason === "override" || /^(scene_guard|manual)\b/.test(d.detail ?? "");

export function buildEvents(src: EventSources): ServerEvent[] {
  const events: ServerEvent[] = [];
  const add = (time: string, kind: ServerEventKind, tag: string, title: string, detail: string | null, problem = false, sessionId: string | null = null) => {
    const timeMs = Date.parse(time);
    if (Number.isFinite(timeMs)) events.push({ timeMs, kind, title, detail, problem, tag: `${kind}:${tag}`, sessionId });
  };

  for (const s of src.rows?.liveSessions ?? []) {
    add(s.created_at, "session", "start", "Session started", join(src.rows?.keyLabels[s.key_id], s.latency_ms != null ? `delay ${s.latency_ms} ms` : null), false, s.id);
    if (s.ended_at) add(s.ended_at, "session", "end", "Session ended", null, false, s.id);
    if (s.revoked_at) add(s.revoked_at, "session", "revoked", "Session revoked", null, true, s.id);
  }

  const seenLive = new Set<string>();
  for (const c of src.rows?.ingestSessions ?? []) {
    const again = c.live_session_id !== null && seenLive.has(c.live_session_id);
    if (c.live_session_id) seenLive.add(c.live_session_id);
    add(c.started_at, "connection", again ? "reconnect" : "connect", again ? "Reconnected" : "Connected", c.protocol, again, c.live_session_id);
    if (c.ended_at) add(c.ended_at, "connection", "disconnect", "Disconnected", c.last_bitrate_kbps != null ? `last ${c.last_bitrate_kbps} kbps` : null, false, c.live_session_id);
  }

  let lastState: string | null = null;
  for (const f of src.feed ?? []) {
    if (f.state && f.state !== lastState) add(f.time, "feed", f.state, `Feed ${f.state}`, null, !OK_FEED_STATES.has(f.state));
    lastState = f.state || lastState;
  }

  for (const d of src.decisions ?? []) {
    if (d.outcome === "skipped" && userSwitched(d)) {
      add(d.time, "switch", "skipped_user", `Switch skipped (user switched): ${scenes(d.fromScene, d.toScene)}`, join(d.reason, d.detail));
      continue;
    }
    add(d.time, "switch", d.outcome, `Switch ${d.outcome.replace("_", " ")}: ${scenes(d.fromScene, d.toScene)}`, join(d.reason, d.detail, d.error), d.outcome === "failed" || d.outcome === "skipped");
  }
  for (const e of src.streamSwitches ?? []) {
    const data = (e.event_data ?? {}) as Record<string, unknown>;
    add(e.created_at, "switch", "done", `Switch: ${scenes(text(data.from_scene), text(data.to_scene))}`, join(text(data.reason), text(data.detail)));
  }

  for (const e of src.obsEvents ?? []) {
    add(e.time, "obs", e.event, `Cloud OBS ${e.event.replace("_", " ")}`, e.reason, e.event !== "auto_restarted");
  }
  for (const e of src.apiErrors ?? []) {
    add(e.time, "api", "error", `API call failed: ${e.action.replace(/_/g, " ")}`, `${e.reason} (${e.status})`, true);
  }

  return events
    .sort((a, b) => a.timeMs - b.timeMs)
    .map((e) => ({ ...e, title: redact(e.title), detail: e.detail === null ? null : redact(e.detail) }));
}
