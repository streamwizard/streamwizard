import { TwitchApi } from "@repo/twitch-api";
import { APP_SUBSCRIPTIONS, eventSubWebhookCallback } from "@repo/twitch-eventsub/subscriptions";
import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { getWebhookSecret } from "@/modules/eventsub/message";

// The EventSub subscriptions about the app itself (@repo/twitch-eventsub's
// APP_SUBSCRIPTIONS). Nobody's login creates these, so this process does: at
// the start and every hour it creates the ones that are missing.

const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 30 * 1000;

/** Twitch is delivering, or still has to call the webhook to check it. */
const ALIVE = new Set(["enabled", "webhook_callback_verification_pending"]);

/** Creates the app subscriptions that don't exist for `callback`, and returns their types. A dead one is replaced. */
export async function ensureAppSubscriptions(callback: string): Promise<string[]> {
  const { eventsub } = new TwitchApi();
  const created: string[] = [];
  for (const { type, version, condition } of APP_SUBSCRIPTIONS) {
    const { data } = await eventsub.getSubscriptionsPage({ type });
    // Another environment on the same Twitch app has its own callback.
    const ours = data.filter((sub) => sub.transport.callback === callback);
    if (ours.some((sub) => ALIVE.has(sub.status))) continue;
    for (const dead of ours) await eventsub.deleteSubscription(dead.id, "");
    await eventsub.createSubscription(
      {
        type,
        version,
        condition: condition(env.TWITCH_CLIENT_ID),
        transport: { method: "webhook", callback, secret: getWebhookSecret() },
      },
      "",
    );
    created.push(type);
  }
  return created;
}

const callback = eventSubWebhookCallback(env.STREAMWIZARD_API_URL);

/** Null (off) without HTTPS, which Twitch asks of a webhook: a local rest-api. */
export const appSubscriptions = callback.startsWith("https://")
  ? createIntervalJob({
      name: "app-subscriptions",
      firstDelayMs: FIRST_CHECK_DELAY_MS,
      intervalMs: CHECK_INTERVAL_MS,
      pass: () => ensureAppSubscriptions(callback),
      onDone: (created) => {
        if (created.length > 0) console.log(`[app-subscriptions] created ${created.join(", ")}`);
      },
      errorContext: "app-subscriptions: check",
    })
  : null;
