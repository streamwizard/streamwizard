import type { EventSubNotificationPayload, EventSubSubscriptionType } from "@repo/types/eventsub";
import { z } from "zod";
import { TwitchApi } from "@repo/twitch-api";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { extractReceivingBroadcasterId } from "@repo/twitch-eventsub/receiving-broadcaster";
import { supabase } from "@repo/supabase";
import { getTwitchIntegrationByBroadcasterId } from "@repo/supabase/queries/users/user";
import { registerTwitchHandlers } from "@/modules/eventsub/register";

/**
 * Context passed to all Twitch event handlers in rest-api
 */
export interface RestApiHandlerContext {
  twitchApi: TwitchApi;
  /**
   * The StreamWizard user the event is for: hand it on, so it is looked up once
   * per event. Errors are reported under this, never the Twitch id.
   */
  userId: string;
  /**
   * The event is no newer than this: when Twitch first sent it, also when this
   * is a later delivery. Compare with it before undoing anything the user or a
   * newer event may have done since.
   */
  happenedBy: Date;
}

/**
 * Handler function signature
 */
type EventHandler<TData = unknown> = (
  data: TData,
  context: RestApiHandlerContext
) => Promise<void>;

/** "retry" when the event was not handled and Twitch should deliver it again. */
export type EventOutcome = "done" | "retry";

interface HandlerOptions {
  /**
   * Ask Twitch to deliver the event again when the handler throws. Only for a
   * handler that is safe to repeat: the next delivery runs it from the start.
   */
  retryOnFailure?: boolean;
  /**
   * Names the user when the channel has no Twitch integration row. Without it,
   * or when it finds nobody, such an event is skipped.
   */
  findUserId?: (broadcasterId: string) => Promise<string | null>;
}

interface RegisteredHandler {
  run: (data: unknown, context: RestApiHandlerContext) => Promise<EventOutcome>;
  findUserId?: HandlerOptions["findUserId"];
}

// Handlers run once per notification, so a broken one fails on every event.
// Report the first failure, then once an hour per type and error. A payload
// that stops matching its schema stays broken until a deploy: once per type.
const allowHandlerReport = createReportThrottle({ intervalMs: 60 * 60_000 });
const allowSchemaReport = createReportThrottle({ intervalMs: Number.POSITIVE_INFINITY });

/**
 * Handler Registry for rest-api Twitch EventSub events
 */
export class HandlerRegistry {
  private twitchHandlers = new Map<string, RegisteredHandler>();

  constructor() {
    registerTwitchHandlers(this);
  }

  /**
   * Register a handler for a Twitch EventSub event type
   */
  registerTwitchHandler<TData = unknown>(
    eventType: EventSubSubscriptionType,
    handler: EventHandler<TData>,
    schema?: z.ZodType<TData>,
    options: HandlerOptions = {}
  ): void {
    const run: RegisteredHandler["run"] = async (data, context) => {
      const { userId } = context;
      let parsedData = data as TData;
      if (schema) {
        const result = schema.safeParse(data);
        if (!result.success) {
          if (allowSchemaReport(eventType)) reportError(result.error, "eventsub: schema mismatch", { type: eventType, userId });
          return "done";
        }
        parsedData = result.data;
      }
      try {
        await handler(parsedData, context);
        return "done";
      } catch (error) {
        if (allowHandlerReport(`${eventType} ${errorFingerprint(error)}`)) {
          reportError(error, "eventsub: handler", { type: eventType, userId });
        }
        return options.retryOnFailure ? "retry" : "done";
      }
    };
    this.twitchHandlers.set(eventType, { run, findUserId: options.findUserId });
  }

  /** The StreamWizard user the event is for, or null for a channel we don't know. Throws when that can't be read. */
  private async findUserId(eventType: EventSubSubscriptionType, broadcasterId: string): Promise<string | null> {
    const { data: broadcaster, error } = await getTwitchIntegrationByBroadcasterId(supabase, broadcasterId);
    if (broadcaster) return broadcaster.user_id;
    // PGRST116 is .single() finding no row: a channel we don't know.
    if (error && error.code !== "PGRST116") throw error;
    return (await this.twitchHandlers.get(eventType)?.findUserId?.(broadcasterId)) ?? null;
  }

  /**
   * Process Twitch EventSub events with broadcaster validation. An event is
   * only asked for again when nothing ran for it (the lookup failed) or its
   * handler is registered as safe to repeat.
   */
  async processTwitchEvent(
    eventType: EventSubSubscriptionType,
    data: EventSubNotificationPayload,
    condition: Record<string, unknown> | undefined,
    happenedBy: Date,
  ): Promise<EventOutcome> {
    const broadcasterId = extractReceivingBroadcasterId(eventType, condition, data as unknown as Record<string, unknown>);

    if (!broadcasterId) {
      throw new Error(`No broadcaster id found in ${eventType} event`);
    }

    let userId: string | null;
    try {
      userId = await this.findUserId(eventType, broadcasterId);
    } catch (error) {
      if (allowHandlerReport(`lookup ${errorFingerprint(error)}`)) {
        reportError(error, "eventsub: broadcaster lookup", { type: eventType });
      }
      return "retry";
    }
    if (!userId) {
      console.warn(`[eventsub] ${eventType} for a broadcaster we don't know, skipped`);
      return "done";
    }

    const handler = this.twitchHandlers.get(eventType);
    if (!handler) {
      console.warn(`[eventsub] no handler for ${eventType}`);
      return "done";
    }

    const twitchApi = new TwitchApi(broadcasterId);
    const context: RestApiHandlerContext = { twitchApi, userId, happenedBy };

    return handler.run(data, context);
  }
}

export const handlers = new HandlerRegistry();
