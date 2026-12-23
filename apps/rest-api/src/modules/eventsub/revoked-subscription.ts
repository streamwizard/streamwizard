import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getTwitchIntegrationByBroadcasterId } from "@repo/supabase/queries/users/user";
import { TwitchApi } from "@repo/twitch-api";
import type { EventSubSubscriptionMetadata } from "@repo/types/eventsub";
import { retry } from "@/lib/retry";
import { getWebhookSecret } from "@/modules/eventsub/message";

/**
 * Waits between tries to subscribe again, about an hour in total. Whatever
 * made the deliveries fail (a database outage, say) can fail these too.
 */
const RECREATE_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 40 * 60_000];

/**
 * Cleans up a subscription Twitch revoked. Twitch keeps counting it against
 * the quota until it is deleted, whatever the reason was. When the reason is
 * that our webhook failed too often, the channel still wants its events, so an
 * identical subscription takes its place. Never throws.
 */
export async function replaceRevokedSubscription(
  subscription: EventSubSubscriptionMetadata,
  delaysMs: readonly number[] = RECREATE_DELAYS_MS,
): Promise<void> {
  const { id, type, status, transport } = subscription;
  const details = { subscriptionId: id, subscriptionType: type };

  try {
    await new TwitchApi().eventsub.deleteSubscription(id, "");
  } catch (error) {
    reportError(error, "eventsub.delete-revoked-subscription", details);
  }

  if (status !== "notification_failures_exceeded" || transport.method !== "webhook") return;
  const { callback } = transport;
  try {
    await retry(() => subscribeAgain(subscription, callback), delaysMs);
  } catch (error) {
    reportError(error, "eventsub.recreate-subscription", details);
  }
}

async function subscribeAgain({ type, version, condition }: EventSubSubscriptionMetadata, callback: string): Promise<void> {
  // The account may be deleted by now, and then nobody wants these events.
  if (condition.broadcaster_user_id) {
    const { error } = await getTwitchIntegrationByBroadcasterId(supabase, condition.broadcaster_user_id);
    if (error?.code === "PGRST116") return;
    if (error) throw error;
  }

  try {
    await new TwitchApi().eventsub.createSubscription(
      { type, version, condition: { ...condition }, transport: { method: "webhook", callback, secret: getWebhookSecret() } },
      "",
    );
  } catch (error) {
    // 409: it exists again already, the streamer signed in meanwhile.
    if ((error as { response?: { status?: number } }).response?.status !== 409) throw error;
  }
}
