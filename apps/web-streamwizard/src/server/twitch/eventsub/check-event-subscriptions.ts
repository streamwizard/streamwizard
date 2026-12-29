import "server-only";
import { reportError } from "@repo/sentry";
import { missingEventSubscriptions } from "@repo/twitch-eventsub/subscriptions";
import CreateEventSubSubscription from "./create-event-subscription";
import getSubscriptionFromTwitch from "./get-subscriptions-from-twitch";
import NeededEventSubscriptions from "./needed-event-subscriptions";

export default async function checkEventSubscriptions(twitchUserId: string, grantedScopes: readonly string[] | null) {
  try {
    const currentSubscriptions = await getSubscriptionFromTwitch(twitchUserId);
    const neededSubscriptions = await NeededEventSubscriptions(twitchUserId, grantedScopes);

    const missingSubscriptions = missingEventSubscriptions(currentSubscriptions, neededSubscriptions);

    if (missingSubscriptions.length > 0) {
      await Promise.all(
        missingSubscriptions.map(async (subscription) => {
          await CreateEventSubSubscription(subscription);
        }),
      );
    }
  } catch (error) {
    reportError(error, "eventsub.checkEventSubscriptions");
  }
}
