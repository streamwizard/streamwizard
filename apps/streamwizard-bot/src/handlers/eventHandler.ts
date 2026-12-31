import { TwitchApi } from "@repo/twitch-api";
import { supabase } from "@repo/supabase";
import { claimTwitchEventMessage } from "@repo/supabase/queries/stream/events";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { extractReceivingBroadcasterId } from "@repo/twitch-eventsub/receiving-broadcaster";
import type { EventSubSubscriptionType, WebSocketNotificationMessage } from "@repo/types/eventsub";
import { z } from "zod";
import { registerTwitchHandlers } from "./twitch";
import { streamEventsLogger } from "@repo/logger";
import { broadcastOverlayEvent } from "../functions/broadcastOverlayEvent";
import { recordStreamLabels } from "../functions/recordStreamLabels";
import { trackEventSubReceived } from "@repo/metrics";
import type { TwitchNotificationInput } from "@repo/workflow-intake/intake";

/**
 * Context passed to all event handlers in smp-bridge
 */
export interface HandlerContext {
  twitchApi: TwitchApi;
}

/**
 * Handler function signatures
 */
type TwitchHandler<TData = unknown> = (data: TData, context: HandlerContext) => Promise<void>;

/**
 * Internal handler wrapper
 */
type InternalHandler = (data: unknown, context: HandlerContext, broadcasterId: string) => Promise<void>;

// Handlers and the event log run once per notification, so a broken one fails
// on every event. Report the first failure, then once an hour per type and
// error. A payload that stops matching its schema stays broken until a
// deploy: once per type.
const allowFailureReport = createReportThrottle({ intervalMs: 60 * 60_000 });
const allowSchemaReport = createReportThrottle({ intervalMs: Number.POSITIVE_INFINITY });

/** How long an alert waits for the answer whether its event is new. */
const CLAIM_TIMEOUT_MS = 1_000;

/**
 * Handler Registry for smp-bridge supporting both Twitch and Minecraft events
 */
export class HandlerRegistry {
  private twitchHandlers = new Map<string, InternalHandler>();
  /** Queues events for workflows; set by index.ts when the workflow intake is on. Must not throw. */
  private workflowSink: ((n: TwitchNotificationInput) => Promise<void>) | null = null;
  /** Per channel, done once every event so far knows whether it is new. */
  private readonly claims = new Map<string, Promise<void>>();
  /** The events being handled, and what is saved next to them. */
  private readonly running = new Set<Promise<unknown>>();

  setWorkflowSink(sink: (n: TwitchNotificationInput) => Promise<void>): void {
    this.workflowSink = sink;
  }

  constructor() {
    registerTwitchHandlers(this);
  }

  // ============================================================================
  // Twitch Handlers
  // ============================================================================

  /**
   * Register a handler for a Twitch EventSub event type
   */
  registerTwitchHandler<TData = unknown>(
    eventType: EventSubSubscriptionType,
    handler: TwitchHandler<TData>,
    schema?: z.ZodType<TData>,
  ): void {
    this.twitchHandlers.set(eventType, async (data, context, broadcasterId) => {
      let parsedData = data as TData;
      if (schema) {
        const result = schema.safeParse(data);
        if (!result.success) {
          if (allowSchemaReport(eventType)) reportBroadcasterError(supabase, result.error, "eventsub: schema mismatch", broadcasterId, { type: eventType });
          return;
        }
        parsedData = result.data;
      }
      try {
        await handler(parsedData, context);
      } catch (error) {
        if (allowFailureReport(`${eventType} ${errorFingerprint(error)}`)) {
          reportBroadcasterError(supabase, error, "eventsub: handler", broadcasterId, { type: eventType });
        }
      }
    });
  }

  /**
   * Twitch can deliver a message twice, also to two bots at once during a
   * deploy, so the database decides which delivery is handled. Without an
   * answer in time the event goes on: an alert that plays twice is better than
   * one that doesn't play.
   */
  private async isFirstDelivery(messageId: string, eventType: string, broadcasterId: string): Promise<boolean> {
    try {
      const { data, error } = await claimTwitchEventMessage(supabase, messageId, AbortSignal.timeout(CLAIM_TIMEOUT_MS));
      if (error) throw error;
      return data.length > 0;
    } catch (error) {
      if (allowFailureReport(`claim ${errorFingerprint(error)}`)) {
        reportBroadcasterError(supabase, error, "eventsub: claim message", broadcasterId, { type: eventType });
      }
      return true;
    }
  }

  /**
   * isFirstDelivery, answered in the order the events came in: a hype train's
   * end must not reach the overlay before its last progress. They all ask at
   * once, so an event waits CLAIM_TIMEOUT_MS at most.
   */
  private async isFirstDeliveryInTurn(messageId: string, eventType: string, broadcasterId: string): Promise<boolean> {
    const isFirst = this.isFirstDelivery(messageId, eventType, broadcasterId);
    const turn = Promise.all([isFirst, this.claims.get(broadcasterId)]).then(() => {});
    this.claims.set(broadcasterId, turn);
    await turn;
    if (this.claims.get(broadcasterId) === turn) this.claims.delete(broadcasterId);
    return isFirst;
  }

  private track<T>(work: Promise<T>): Promise<T> {
    this.running.add(work);
    const done = () => void this.running.delete(work);
    work.then(done, done);
    return work;
  }

  /** Resolves once nothing is running, including what started meanwhile. */
  async settled(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled(this.running);
  }

  /**
   * Process Twitch EventSub events
   */
  processTwitchEvent(eventType: EventSubSubscriptionType, data: WebSocketNotificationMessage): Promise<void> {
    return this.track(this.handleTwitchEvent(eventType, data));
  }

  private async handleTwitchEvent(
    eventType: EventSubSubscriptionType,
    data: WebSocketNotificationMessage,
  ): Promise<void> {
    const handler = this.twitchHandlers.get(eventType);
    trackEventSubReceived("streamwizard-bot", eventType, !!handler, "websocket");

    const broadcasterId = extractReceivingBroadcasterId(
      eventType,
      data.payload.subscription?.condition as Record<string, unknown> | undefined,
      data.payload.event,
    );

    if (!broadcasterId) {
      console.warn(`[eventsub] no broadcaster id in ${eventType} event, skipped`);
      return;
    }

    // Chat isn't checked: a write per message is too much for a busy channel,
    // and a workflow that listens to chat already starts once per message.
    if (eventType !== "channel.chat.message") {
      if (!(await this.isFirstDeliveryInTurn(data.metadata.message_id, eventType, broadcasterId))) return;

      // Fire-and-forget so the overlay broadcast isn't held up by the insert.
      const logged = streamEventsLogger
        .logTwitchEvent({
          broadcaster_id: broadcasterId,
          event_type: eventType,
          event_data: data.payload.event,
          metadata: data.metadata,
        })
        .catch((error) => {
          if (allowFailureReport(`log ${eventType} ${errorFingerprint(error)}`)) {
            reportBroadcasterError(supabase, error, "eventsub: log event", broadcasterId, { type: eventType });
          }
        });
      void this.track(logged);

      // Latest follower/sub/cheer/... for the overlay labels, live or not.
      // Not awaited either: it catches and reports its own errors.
      void this.track(recordStreamLabels(broadcasterId, eventType, data.payload.event));
    }

    // Caught here so a failed broadcast still lets the bot handler run.
    await broadcastOverlayEvent(broadcasterId, eventType, data.payload.event).catch((error) => {
      if (allowFailureReport(`overlay ${eventType} ${errorFingerprint(error)}`)) {
        reportBroadcasterError(supabase, error, "eventsub: overlay broadcast", broadcasterId, { type: eventType });
      }
    });
    // Workflows run in their own engine; this only queues the event (and never throws).
    await this.workflowSink?.({
      subscriptionType: eventType,
      messageId: data.metadata.message_id,
      timestamp: data.metadata.message_timestamp,
      broadcasterId,
      event: data.payload.event,
    });

    const twitchApi = new TwitchApi(broadcasterId);

    const context: HandlerContext = {
      twitchApi,
    };

    // Overlay-only event types have no bot handler; trackEventSubReceived
    // above already records that.
    if (!handler) return;

    await handler(data.payload.event, context, broadcasterId);
  }
}

export const handlers = new HandlerRegistry();
