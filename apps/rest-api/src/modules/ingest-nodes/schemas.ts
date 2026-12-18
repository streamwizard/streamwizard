import { z } from "zod";
import { ingestSessionEndReasonSchema } from "@repo/schemas/ws-server";
import { claimToken, ipv4, mbCount, selfReportedIp } from "@/lib/node-schemas";
import { SCENE_UUID_RE } from "@/modules/auto-switcher/schemas";
import { wireIdSchema } from "@/modules/live-sessions/schemas";

// Bodies an ingest node sends to /api/ingest-nodes/*. A node never names a
// user or its own node id: rest-api takes the node from its API key and the
// user from the stream key or the session row. Unlisted keys are stripped,
// not refused, so a node sending a field we don't take keeps working.

/** POST /claim: install.sh on a fresh VM, with only the claim token. */
export const claimIngestNodeSchema = z.object({
  token: claimToken,
  cpu_cores: z.number().int().min(0).max(4096).optional(),
  ram_total_mb: mbCount.optional(),
  storage_total_mb: mbCount.optional(),
  public_ip: selfReportedIp,
  lan_ip: selfReportedIp,
  tailscale_ip: selfReportedIp,
});
export type ClaimIngestNodeInput = z.infer<typeof claimIngestNodeSchema>;

/**
 * PATCH /me: the node reports its Tailscale IP once it has joined (`tailscale
 * ip -4`, install.sh) and the Rust ingest's build version
 * (the Rust ingest at start-up, SWIRL-425). At least one of the two.
 */
export const patchIngestNodeMeSchema = z
  .object({
    tailscale_ip: ipv4.optional(),
    // An image tag (sha-abc1234, v1.2.0, 0.1.0-dev).
    ingest_version: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/)
      .optional(),
  })
  .refine((b) => b.tailscale_ip !== undefined || b.ingest_version !== undefined);

/** "swl": StreamWizard Live, the phone app's own protocol (the Rust ingest). */
const protocol = z.enum(["rtmp", "srt", "srtla", "swl"]);
const remoteIp = z.string().max(64).nullable().optional();

/**
 * POST /sessions: authorize a stream key, or a StreamWizard Live session by
 * its wire id, and open a session.
 */
const streamKey = z.string().min(1).max(256);

export const openIngestSessionSchema = z.union([
  z.object({
    protocol: protocol.exclude(["swl"]),
    stream_key: streamKey,
    remote_ip: remoteIp,
  }),
  z.object({
    protocol: z.literal("swl"),
    live_session_id: wireIdSchema,
    remote_ip: remoteIp,
  }),
]);
export type OpenIngestSessionInput = z.infer<typeof openIngestSessionSchema>;

/** POST /srt-passphrase (SWIRL-502): the key in the body, never in the URL. */
export const srtPassphraseLookupSchema = z.object({ stream_key: streamKey });

/** POST /sessions/:id/end */
export const endIngestSessionSchema = z.object({
  last_bitrate_kbps: z.number().finite().nonnegative().nullable(),
  /** Why the node ended it (SWIRL-485); an unknown value is dropped, never refused. */
  reason: ingestSessionEndReasonSchema,
});

/**
 * POST /sessions/:id/privacy-scene (SWIRL-441): the scene the phone asked
 * for. Strict, unlike the rest: the body only ever names one scene.
 */
export const privacySceneSchema = z.strictObject({ scene_uuid: z.string().regex(SCENE_UUID_RE) });

const stat = z.number().finite().nullable().optional();

/** POST /session-stats: the node's 30-second batch of quality samples. */
export const ingestSessionStatsSchema = z.object({
  rows: z
    .array(
      z.object({
        session_id: z.uuid(),
        protocol,
        recorded_at: z.iso.datetime(),
        kbps: stat,
        mbps_recv_rate: stat,
        mbps_bandwidth: stat,
        rtt_ms: stat,
        pkt_recv_loss: stat,
        pkt_recv_drop: stat,
        pkt_recv_retrans: stat,
        pkt_recv_loss_total: stat,
        byte_recv_total: stat,
      }),
    )
    .max(5000),
});
export type IngestSessionStatsRow = z.infer<typeof ingestSessionStatsSchema>["rows"][number];
