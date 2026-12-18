import type { LiveApiErrorEvent, LiveObsInstanceEvent, LiveSwitchDecision } from "@repo/metrics";
import { redact } from "@repo/schemas/redact";
import type { LiveServerSideRows, SceneSwitchEventRow } from "@repo/supabase/queries/live/server-side";

// One time-ordered event list for the "Server side" section (SWIRL-498):
// sessions, connections and reconnects, feed state changes, scene switches
// (done, failed, skipped), Cloud OBS crashes and failed API calls. Titles
// and details are redacted here, whatever the source did already.

export type ServerEventKind = "session" | "connection" | "feed" | "switch" | "obs" | "api";

export interface ServerEvent {
  timeMs: number;
  kind: ServerEventKind;
  title: string;
  detail: string | null;
  /** Something went wrong: shown with a warning badge (and its word), never colour alone. */
  problem: boolean;
}

const MAX_EVENTS = 1000;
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

export function buildEvents(src: EventSources): ServerEvent[] {
  const events: ServerEvent[] = [];
  const add = (time: string, kind: ServerEventKind, title: string, detail: string | null, problem = false) => {
    const timeMs = Date.parse(time);
    if (Number.isFinite(timeMs)) events.push({ timeMs, kind, title, detail, problem });
  };

  for (const s of src.rows?.liveSessions ?? []) {
    add(s.created_at, "session", "Session started", join(src.rows?.keyLabels[s.key_id], s.latency_ms != null ? `delay ${s.latency_ms} ms` : null));
    if (s.ended_at) add(s.ended_at, "session", "Session ended", null);
    if (s.revoked_at) add(s.revoked_at, "session", "Session revoked", null, true);
  }

  const seenLive = new Set<string>();
  for (const c of src.rows?.ingestSessions ?? []) {
    const again = c.live_session_id !== null && seenLive.has(c.live_session_id);
    if (c.live_session_id) seenLive.add(c.live_session_id);
    add(c.started_at, "connection", again ? "Reconnected" : "Connected", c.protocol, again);
    if (c.ended_at) add(c.ended_at, "connection", "Disconnected", c.last_bitrate_kbps != null ? `last ${c.last_bitrate_kbps} kbps` : null);
  }

  let lastState: string | null = null;
  for (const f of src.feed ?? []) {
    if (f.state && f.state !== lastState) add(f.time, "feed", `Feed ${f.state}`, null, !OK_FEED_STATES.has(f.state));
    lastState = f.state || lastState;
  }

  for (const d of src.decisions ?? []) {
    add(d.time, "switch", `Switch ${d.outcome.replace("_", " ")}: ${scenes(d.fromScene, d.toScene)}`, join(d.reason, d.detail, d.error), d.outcome === "failed");
  }
  for (const e of src.streamSwitches ?? []) {
    const data = (e.event_data ?? {}) as Record<string, unknown>;
    add(e.created_at, "switch", `Switch: ${scenes(text(data.from_scene), text(data.to_scene))}`, join(text(data.reason), text(data.detail)));
  }

  for (const e of src.obsEvents ?? []) {
    add(e.time, "obs", `Cloud OBS ${e.event.replace("_", " ")}`, e.reason, e.event !== "auto_restarted");
  }
  for (const e of src.apiErrors ?? []) {
    add(e.time, "api", `API call failed: ${e.action.replace(/_/g, " ")}`, `${e.reason} (${e.status})`, true);
  }

  return events
    .sort((a, b) => a.timeMs - b.timeMs)
    .slice(-MAX_EVENTS)
    .map((e) => ({ ...e, title: redact(e.title), detail: e.detail === null ? null : redact(e.detail) }));
}
