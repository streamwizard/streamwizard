import { guidSchema } from "@repo/schemas/ids";
import { z } from "zod";
import { LIVE_LATENCY_MS_MIN, LIVE_SESSION_LATENCY_MS_MAX } from "@/schemas/env";

// Input for /api/live/* (the StreamWizard Live phone app, signed in), and the
// session id that the ingest nodes' lookups share with it.

/** A session's 64-bit id on the wire, as 16 lowercase hex characters: a JS number can't hold it. Never all zero. */
export const wireIdSchema = z
  .string()
  .regex(/^[0-9a-f]{16}$/)
  .refine((id) => id !== "0000000000000000");

export const LATENCY_MS_ERROR = `latency_ms must be a whole number of milliseconds, ${LIVE_LATENCY_MS_MIN}-${LIVE_SESSION_LATENCY_MS_MAX}`;
export const LATENCY_MAX_MS_ERROR = `latency_max_ms must be a whole number of milliseconds, ${LIVE_LATENCY_MS_MIN}-${LIVE_SESSION_LATENCY_MS_MAX}, and not below latency_ms`;

const latencyMs = (error: string) =>
  z.number({ error }).int({ error }).min(LIVE_LATENCY_MS_MIN, { error }).max(LIVE_SESSION_LATENCY_MS_MAX, { error });

/** POST /api/live/sessions */
export const createLiveSessionSchema = z
  .object({
    /** One of the account's stream keys. Absent: its only active one. */
    stream_key_id: guidSchema.optional(),
    /** An ingest region (ingest_regions.id). Absent or unknown: the first one. */
    region: z
      .string()
      .regex(/^[a-z0-9-]{1,32}$/)
      .optional(),
    /** The delay the streamer picked. What the session gets is up to latency.ts. */
    latency_ms: latencyMs(LATENCY_MS_ERROR).optional(),
    /** How far the ingest may let the delay grow by itself. Absent: not at all. */
    latency_max_ms: latencyMs(LATENCY_MAX_MS_ERROR).optional(),
    /** The phone's own id for this stream, made when a person presses "Go live". Absent: an older app. */
    stream_id: guidSchema.optional(),
    /** The app asks by itself, for a stream it lost. Then it doesn't take the key from another stream. */
    recovering: z.boolean().optional(),
  })
  .refine(
    ({ latency_ms, latency_max_ms }) =>
      latency_max_ms === undefined || latency_ms === undefined || latency_max_ms >= latency_ms,
    { message: LATENCY_MAX_MS_ERROR, path: ["latency_max_ms"] },
  )
  .refine(({ stream_id, recovering }) => !recovering || stream_id !== undefined, { path: ["stream_id"] });
export type CreateLiveSessionInput = z.infer<typeof createLiveSessionSchema>;
