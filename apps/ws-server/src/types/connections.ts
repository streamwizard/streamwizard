import type { OverlayEvents } from "@repo/schemas/widgets/overlay-events";
import type { CONNECTION_ROLES } from "@/modules/connections/schemas";

export interface ConnectionData {
  role: (typeof CONNECTION_ROLES)[number];
  userId: string;
  /** Subscriber only: event types from `?channels=` CSV. Empty = every type. */
  channels: Set<string>;
  connectedAt: number;
  connId: string;
  /**
   * Consumer-only: message types this consumer wants (from `?types=` CSV).
   * Empty/absent = every bot-routed type. Unlike subscriber `channels`, a
   * consumer sees ALL users' rooms — the role is gated on a service token.
   */
  consumerTypes?: Set<string>;
  /** Consumer-only: it is in test mode (`?dry_run=1`) and acts on nothing. */
  dryRun?: boolean;
  /**
   * Who a bot, consumer, ingest-node or monitor connection is ("streamwizard-bot",
   * "ingest-node:<id>"). Taken from the verified service token.
   */
  source?: string;
  /**
   * Ingest-node only: the node this socket speaks for, from the `node` claim
   * of the token rest-api signed. Never from anything the node sends.
   */
  ingestNodeId?: string;
  /**
   * Ingest-node only: this node has sent a node_health frame. Such a node
   * writes no metrics of its own, so ws-server writes them.
   */
  reportsNodeHealth?: boolean;
  /**
   * Subscriber only: the credential the upgrade was authorised with,
   * so it can be re-checked later (see revoke.ts). "scene" is an overlay's
   * subscriber_token (with that overlay's id), "session" a dashboard user's
   * Supabase JWT (with the id of the sign-in session it belongs to).
   */
  credential?: { kind: "scene" | "session"; token: string; sceneId?: string; sessionId?: string };
  /**
   * Overlay links only: the events that overlay's widgets use, and the elements
   * that was worked out from (see modules/rooms/overlay-events.ts).
   */
  overlay?: { events: OverlayEvents; elements?: string };
}
