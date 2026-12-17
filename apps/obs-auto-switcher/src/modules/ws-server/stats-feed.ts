import type { z } from "zod";
import { autoSwitcherConfigSchema } from "@repo/schemas/auto-switcher/auto-switcher";
import { IngestStatsPayloadSchema, type IngestStatsPayload } from "@repo/schemas/streamwizard-events";
import {
  type ConsumerEventOf,
  ingestSessionEndedPayloadSchema,
  type IngestSessionEndedPayload,
  parseConsumerFrame as parseFrame,
} from "@repo/schemas/ws-server";
import { trackAutoSwitcherEvent } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { ServiceSocket, type AuthHeaderProvider } from "@repo/ws-client/service-socket";


/** The one field of a config push the store reads: which row to re-read. */
const configPushSchema = autoSwitcherConfigSchema.pick({ user_id: true });
export type ConfigPush = z.infer<typeof configPushSchema>;

export interface StatsFeedHandlers {
  onIngestStats: (userId: string, payload: IngestStatsPayload) => void;
  onConfigPush: (userId: string, payload: ConfigPush) => void;
  onSessionEnded?: (userId: string, payload: IngestSessionEndedPayload) => void;
}

// Stats arrive about once a second per live user, so a handler that breaks on
// one message breaks on every one after it: report each reason once an hour.
const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });

/** The payload schema of each frame type this service handles. What each
 *  handler gets is parsed, so nothing that drives a scene switch is a cast. */
const FRAME_SCHEMAS = {
  "streamwizard.ingest_stats": IngestStatsPayloadSchema,
  "streamwizard.auto_switcher_config": configPushSchema,
  "streamwizard.ingest_session_ended": ingestSessionEndedPayloadSchema,
};

/** A consumer frame, parsed. */
export type ConsumerEvent = ConsumerEventOf<typeof FRAME_SCHEMAS>;

/** Parses one frame from ws-server's consumer feed (see `parseConsumerFrame` in @repo/schemas/ws-server). */
export function parseConsumerFrame(raw: string) {
  return parseFrame(raw, FRAME_SCHEMAS);
}

export type { AuthHeaderProvider };

// Consumer-role client on ws-server: receives every user's ingest stats and
// config pushes, server-to-server. Reconnects through ServiceSocket.
export class StatsFeed {
  private socket: ServiceSocket;
  /** Malformed-frame reasons already logged, so a bad producer shows up once. */
  private warned = new Set<string>();

  constructor(
    url: string,
    authHeader: AuthHeaderProvider,
    private handlers: StatsFeedHandlers,
  ) {
    const types = ["streamwizard.ingest_stats", "streamwizard.auto_switcher_config", "streamwizard.ingest_session_ended"].join(",");
    this.socket = new ServiceSocket({
      url,
      query: { role: "consumer", types },
      authHeader,
      name: "stats-feed",
      noCredentialMessage: "no ws-server credential (WS_SERVICE_SIGNING_JWK); stats feed is off",
      onMessage: (data) => this.handleMessage(data),
      onReconnect: () => trackAutoSwitcherEvent("feed_reconnect"),
    });
  }

  connect(): void {
    this.socket.connect();
  }

  disconnect(): void {
    this.socket.disconnect();
  }

  private handleMessage(data: unknown): void {
    const frame = parseConsumerFrame(String(data));
    if (!frame.ok) {
      if (!this.warned.has(frame.reason)) {
        this.warned.add(frame.reason);
        console.warn(`[stats-feed] dropped a malformed frame (${frame.reason})`);
      }
      return;
    }
    const ev = frame.event;
    if (!ev) return;
    // One bad message must not reach the process handler, which exits.
    try {
      switch (ev.type) {
        case "streamwizard.ingest_stats":
          this.handlers.onIngestStats(ev.userId, ev.payload);
          break;
        case "streamwizard.auto_switcher_config":
          this.handlers.onConfigPush(ev.userId, ev.payload);
          break;
        case "streamwizard.ingest_session_ended":
          this.handlers.onSessionEnded?.(ev.userId, ev.payload);
          break;
      }
    } catch (err) {
      if (allowReport(`${ev.type} ${errorFingerprint(err)}`)) {
        reportError(err, "stats-feed: message", { userId: ev.userId, type: ev.type });
      }
    }
  }
}
