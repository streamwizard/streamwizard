import { z } from "zod";
import { LIVE_LATENCY_MS_MIN, LIVE_SESSION_LATENCY_MS_MAX } from "@/schemas/env";

// Input for /api/live/* (the StreamWizard Live phone app, signed in) and the
// session id format the ingest node lookup shares.

/**
 * A session's 64-bit wire id as 16 lowercase hex characters. A string
 * because a JS number can't hold a u64. Never all zero.
 */
export const wireIdSchema = z
  .string()
  .regex(/^[0-9a-f]{16}$/)
  .refine((id) => id !== "0000000000000000");

export const LATENCY_MS_ERROR = `latency_ms must be a whole number of milliseconds, ${LIVE_LATENCY_MS_MIN}-${LIVE_SESSION_LATENCY_MS_MAX}`;

export const LATENCY_MAX_MS_ERROR = `latency_max_ms must be a whole number of milliseconds, ${LIVE_LATENCY_MS_MIN}-${LIVE_SESSION_LATENCY_MS_MAX}, and not below latency_ms`;

/** POST /api/live/sessions */
export const createLiveSessionSchema = z.object({
  /** One of the user's ingest_stream_keys ids; absent picks the account's only active key. */
  stream_key_id: z.string().uuid().optional(),
  /** An ingest region id (ingest_regions.id); absent or unknown gets the default region. */
  region: z
    .string()
    .regex(/^[a-z0-9-]{1,32}$/)
    .optional(),
  /**
   * The latency budget the streamer picked, in ms. Absent gets
   * LIVE_LATENCY_MS; above LIVE_MAX_LATENCY_MS is capped (latency.ts).
   */
  latency_ms: z
    .number({ message: LATENCY_MS_ERROR })
    .int({ message: LATENCY_MS_ERROR })
    .min(LIVE_LATENCY_MS_MIN, { message: LATENCY_MS_ERROR })
    .max(LIVE_SESSION_LATENCY_MS_MAX, { message: LATENCY_MS_ERROR })
    .optional(),
  /**
   * Auto-grow delay (SWIRL-393): the ceiling the ingest may grow the delay
   * to, in ms. Absent: auto-grow off. Capped like latency_ms (latency.ts).
   */
  latency_max_ms: z
    .number({ message: LATENCY_MAX_MS_ERROR })
    .int({ message: LATENCY_MAX_MS_ERROR })
    .min(LIVE_LATENCY_MS_MIN, { message: LATENCY_MAX_MS_ERROR })
    .max(LIVE_SESSION_LATENCY_MS_MAX, { message: LATENCY_MAX_MS_ERROR })
    .optional(),
}).refine(
  (body) => body.latency_max_ms === undefined || body.latency_ms === undefined || body.latency_max_ms >= body.latency_ms,
  { message: LATENCY_MAX_MS_ERROR, path: ["latency_max_ms"] },
);
