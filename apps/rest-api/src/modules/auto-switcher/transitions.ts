import { trackAutoSwitcherDecision, trackAutoSwitcherEvent } from "@repo/metrics";
import { redact } from "@repo/schemas/redact";
import { TtlCache } from "@repo/ttl-cache";
import { sendChatNotice } from "./chat";
import { readConfigRow } from "./configs";
import { logSwitchEvent } from "./event-log";
import type { Transition } from "./schemas";

/**
 * How long a transition id is remembered. The switcher retries a transition
 * after 1, 2, 4, 8 s and then every 10 s, and gives up after 10 minutes (a
 * chat notice later than that is stale). 15 minutes covers the whole retry
 * window plus clock slack, so every retry of one switch lands on the same
 * entry. rest-api runs one replica; a restart forgets the ids, and with them
 * the chat rate limits, so a retry across a restart can repeat one notice.
 */
export const TRANSITION_MEMORY_MS = 15 * 60_000;

// The entry is the work itself, set before the first await: a second request
// with the same id, even one arriving while the first is still running, waits
// for that work instead of doing it again. A failed run is forgotten, so the
// retry does the work.
const seen = new TtlCache<Promise<void>>({ ttlMs: TRANSITION_MEMORY_MS, maxEntries: 50_000 });

// The newest switch time per user. A chat notice from an older transition
// (a retry that lost the race to a newer switch) would tell chat something
// that is no longer true, so it is skipped; the event is still logged.
const newestAt = new TtlCache<number>({ ttlMs: TRANSITION_MEMORY_MS, maxEntries: 50_000 });

/** Test-only. */
export function resetTransitions(): void {
  seen.deleteWhere(() => true);
  newestAt.deleteWhere(() => true);
}

export interface TransitionDeps {
  readConfigRow: typeof readConfigRow;
  logSwitchEvent: typeof logSwitchEvent;
  sendChatNotice: typeof sendChatNotice;
}

const LIVE_DEPS: TransitionDeps = { readConfigRow, logSwitchEvent, sendChatNotice };

async function apply(userId: string, t: Transition, deps: TransitionDeps): Promise<void> {
  // Throws when the config can't be read: the switcher retries.
  const row = await deps.readConfigRow(userId);
  // The staff diagnostics view (SWIRL-498) sees every switch, whatever the
  // user's event log setting. After the read: a failed read is retried.
  trackAutoSwitcherDecision({
    userId,
    at: t.at,
    outcome: "switched",
    reason: t.reason,
    fromScene: t.from_scene,
    toScene: t.to_scene,
    detail: redact(t.detail),
    sessionId: t.session_id,
  });
  if (!row) return;
  trackAutoSwitcherEvent("switch", t.reason);

  // Equal counts as newest, so a retry of the newest transition still sends.
  const newest = newestAt.get(userId) ?? null;
  const stale = newest !== null && t.at < newest;
  if (!stale) newestAt.set(userId, t.at);

  const entry = {
    at: t.at,
    from_scene: t.from_scene,
    to_scene: t.to_scene,
    reason: t.reason,
    detail: t.detail,
    session_id: t.session_id,
    label: t.label,
  };
  const work: Promise<void>[] = [];
  if (row.log_events_enabled) work.push(deps.logSwitchEvent(userId, entry, t.metrics));
  if (row.chat_notices_enabled && t.chat_notice && !stale) {
    const template = {
      degraded: row.chat_template_degraded,
      offline: row.chat_template_offline,
      recovered: row.chat_template_recovered,
    }[t.chat_notice];
    const vars = {
      bitrate: t.metrics?.kbps ?? undefined,
      rtt: t.metrics?.rtt_ms ?? undefined,
      // drop_pct: {loss} must be the number the switcher judged.
      loss: t.metrics?.drop_pct ?? undefined,
      scene: t.to_scene,
    };
    work.push(deps.sendChatNotice(userId, t.chat_notice, template, vars));
  }
  // Both are soft: they report their own failures and never throw.
  await Promise.all(work);
}

/** Records one confirmed switch once. `duplicate` is true for every later request with the same id. */
export async function recordTransition(
  userId: string,
  t: Transition,
  deps: TransitionDeps = LIVE_DEPS,
): Promise<{ duplicate: boolean }> {
  const key = `${userId}:${t.transition_id}`;
  const existing = seen.get(key);
  if (existing) {
    await existing;
    return { duplicate: true };
  }
  const run = apply(userId, t, deps);
  seen.set(key, run);
  try {
    await run;
  } catch (err) {
    seen.delete(key);
    throw err;
  }
  return { duplicate: false };
}
