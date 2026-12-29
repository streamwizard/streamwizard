import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { listConnectedTwitchChannels } from "@repo/supabase/queries/twitch/scopes";
import { listBannedUserIds } from "@repo/supabase/queries/users/banned-accounts";
import { getTwitchIntegrationByBroadcasterId } from "@repo/supabase/queries/users/user";
import { TwitchApi } from "@repo/twitch-api";
import {
  buildNeededEventSubscriptions,
  eventSubWebhookCallback,
  isLiveSubscription,
  isSameSubscription,
  missingEventSubscriptions,
  type NeededEventSubscription,
} from "@repo/twitch-eventsub/subscriptions";
import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { getWebhookSecret } from "@/modules/eventsub/message";

// The EventSub subscriptions of every channel. web-streamwizard creates them
// when the streamer signs in; one that gets lost after that would stay away
// until the next sign-in, and with it the chat, the alerts or the live status.

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** After the start, so a deploy has settled. */
const FIRST_CHECK_DELAY_MS = 5 * 60 * 1000;

type Channel = Awaited<ReturnType<typeof listConnectedTwitchChannels>>[number];

interface CheckResult {
  created: number;
  /** Channels that couldn't be checked or completed. The next pass tries them again. */
  failed: number;
}

/** An account that was deleted or banned since the list was read gets nothing back. */
async function wantsSubscriptions({ user_id, twitch_user_id }: Channel): Promise<boolean> {
  const { data, error } = await getTwitchIntegrationByBroadcasterId(supabase, twitch_user_id);
  if (error) throw error;
  if (data?.user_id !== user_id) return false;
  return !(await listBannedUserIds(supabase, [user_id])).has(user_id);
}

/** Whether Twitch has it now. False when the streamer's permission for it is gone. */
async function create(subscription: NeededEventSubscription): Promise<boolean> {
  try {
    await new TwitchApi().eventsub.createSubscription(subscription, "");
    return true;
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status;
    // 409: a sign-in or revoked-subscription.ts was first.
    if (status === 403 || status === 409) return false;
    throw error;
  }
}

/** Creates what one channel misses and returns how many. A dead subscription is replaced. */
async function completeChannel(channel: Channel, needed: NeededEventSubscription[]): Promise<number> {
  const { eventsub } = new TwitchApi();
  const { data: current } = await eventsub.getSubscriptions(channel.twitch_user_id);
  const missing = missingEventSubscriptions(current, needed);
  if (missing.length === 0 || !(await wantsSubscriptions(channel))) return 0;

  let created = 0;
  for (const subscription of missing) {
    const dead = current.filter((sub) => !isLiveSubscription(sub) && isSameSubscription(sub, subscription));
    for (const { id } of dead) await eventsub.deleteSubscription(id, "");
    if (await create(subscription)) created += 1;
  }
  return created;
}

/** One channel at a time, which stays far below Twitch's rate limit. */
export async function completeChannelSubscriptions(conduitId: string, callback: string, signal: AbortSignal): Promise<CheckResult> {
  const result: CheckResult = { created: 0, failed: 0 };
  let firstError: unknown;
  for (const channel of await listConnectedTwitchChannels(supabase)) {
    if (signal.aborted) break;
    const needed = buildNeededEventSubscriptions({
      twitchUserId: channel.twitch_user_id,
      grantedScopes: channel.twitch_scopes,
      conduitId,
      webhook: { callback, secret: getWebhookSecret() },
    });
    try {
      result.created += await completeChannel(channel, needed);
    } catch (error) {
      firstError ??= error;
      result.failed += 1;
    }
  }
  // Once per pass: when Twitch is down every channel fails the same way.
  if (result.failed > 0) reportError(firstError, "channel-subscriptions: channel", { failed: result.failed });
  return result;
}

const callback = eventSubWebhookCallback(env.STREAMWIZARD_API_URL);
const conduitId = env.TWITCH_CONDUIT_ID;

/** Null (off) without the conduit, or without HTTPS, which Twitch asks of a webhook: a local rest-api. */
export const channelSubscriptions =
  conduitId && callback.startsWith("https://")
    ? createIntervalJob({
        name: "channel-subscriptions",
        firstDelayMs: FIRST_CHECK_DELAY_MS,
        intervalMs: CHECK_INTERVAL_MS,
        pass: (signal) => completeChannelSubscriptions(conduitId, callback, signal),
        onDone: ({ created }) => {
          if (created > 0) console.warn(`[channel-subscriptions] created ${created} that were missing`);
        },
        errorContext: "channel-subscriptions: check",
      })
    : null;
