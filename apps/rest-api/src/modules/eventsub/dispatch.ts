import { handlers, type EventOutcome } from "@/modules/eventsub/registry";
import type { EventSubNotificationPayload, EventSubSubscriptionType } from "@repo/types/eventsub";

const handleEventsub = async (payload: EventSubNotificationPayload): Promise<EventOutcome> => {
    const { subscription, event } = payload;

    return await handlers.processTwitchEvent(
        subscription.type as EventSubSubscriptionType,
        event,
        subscription.condition as unknown as Record<string, unknown>,
    );
};

export default handleEventsub;
