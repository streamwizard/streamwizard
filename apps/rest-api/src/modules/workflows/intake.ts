import { supabase } from "@repo/supabase";
import { getTwitchIntegrationByBroadcasterId } from "@repo/supabase/queries/users/user";
import { TtlCache } from "@repo/ttl-cache";
import { createLiveWorkflowIntake } from "@repo/workflow-intake/live";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { env } from "@/env";

/**
 * rest-api's workflow intake: stream.online and stream.offline arrive here
 * (the webhook), not at the bot, so the "I go live" / "I go offline"
 * triggers are fed from here. On when REDIS_URL is set.
 */

const owners = new TtlCache<string | null>({ ttlMs: 10 * 60_000, maxEntries: 20_000 });

async function resolveUserId(broadcasterId: string): Promise<string | null> {
  return (
    (await owners.fetch(broadcasterId, async () => (await getTwitchIntegrationByBroadcasterId(supabase, broadcasterId)).data?.user_id ?? null)) ??
    null
  );
}

export const workflowIntake = createLiveWorkflowIntake({ redisUrl: env.REDIS_URL, client: supabase, resolveUserId, source: "rest-api" });

const head = (id: string, broadcasterId: string, occurredAt: Date) => ({
  provider: "twitch" as const,
  id,
  broadcasterId,
  occurredAt: occurredAt.toISOString(),
});

/** "I go live", once per stream: the stream id is the dedupe key. */
export function streamWentLive(stream: { id: string; user_id: string; title: string; game_name: string; started_at: string }): Promise<void> {
  const event: NeutralEvent = {
    // Not now: after a restart this can be late, and the engine starts nothing for what is long past.
    ...head(`online-${stream.id}`, stream.user_id, new Date(stream.started_at)),
    type: "stream.online",
    data: { streamId: stream.id, title: stream.title, category: stream.game_name, startedAt: stream.started_at },
  };
  return workflowIntake?.submit(event) ?? Promise.resolve();
}

/**
 * "I go offline", once per stream when we know it, else once a minute per
 * channel. `endedAt` can be a while ago: the viewer poller ends a stream whose
 * stream.offline never came, and the engine starts nothing for what is long past.
 */
export function streamWentOffline(broadcasterId: string, streamId: string | null, endedAt: Date): Promise<void> {
  const key = streamId ?? `${broadcasterId}-${Math.floor(endedAt.getTime() / 60_000)}`;
  const event: NeutralEvent = {
    ...head(`offline-${key}`, broadcasterId, endedAt),
    type: "stream.offline",
    data: {},
  };
  return workflowIntake?.submit(event) ?? Promise.resolve();
}
