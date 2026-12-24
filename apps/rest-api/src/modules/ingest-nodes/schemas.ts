import { z } from "zod";
import { sceneGuardSchema } from "@repo/obs-node-contract/command";
import { IngestStatsPayloadSchema } from "@repo/schemas/streamwizard-events";
import { ingestSessionEndReasonSchema } from "@repo/schemas/ws-server";
import { claimToken, ipv4, mbCount, selfReportedIp, tailnetIpv4 } from "@/lib/node-schemas";
import { wireIdSchema } from "@/modules/live-sessions/schemas";

// Bodies an ingest node sends to /api/ingest-nodes/*. A node never names a
// user or its own node id: rest-api takes the node from its API key and the
// user from the stream key, the live session or the session row. Unlisted keys are stripped,
// not refused, so a node sending a field we don't take keeps working.

/** On a developer's machine nothing is on a tailnet. Same default as NODE_ENV in schemas/env.ts. */
const isLocalDev = () => (process.env.APP_ENV || process.env.NODE_ENV || "development") === "development";

/**
 * Where OBS fetches this node's streams: its tailnet IPv4 address. An OBS
 * instance reaches private addresses in 100.64.0.0/10 only
 * (instance-firewall.sh). In local development any IPv4 address goes.
 */
const feedAddress = ipv4.refine((ip) => isLocalDev() || tailnetIpv4.safeParse(ip).success);

/** POST /claim: install.sh on a fresh VM, with only the claim token. */
export const claimIngestNodeSchema = z.object({
  token: claimToken,
  cpu_cores: z.number().int().min(0).max(4096).optional(),
  ram_total_mb: mbCount.optional(),
  storage_total_mb: mbCount.optional(),
  public_ip: selfReportedIp,
  lan_ip: selfReportedIp,
  // An address OBS can't use is stored as null, like junk in the two above.
  tailscale_ip: feedAddress.nullable().optional().catch(null),
});
export type ClaimIngestNodeInput = z.infer<typeof claimIngestNodeSchema>;

/**
 * PATCH /me: what the node reports about itself, one or both. Its Tailscale IP
 * once it has joined (`tailscale ip -4`), and the image tag of its ingest at
 * each start.
 */
export const patchIngestNodeMeSchema = z
  .object({
    tailscale_ip: feedAddress.optional(),
    ingest_version: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/)
      .optional(),
  })
  .refine((body) => body.tailscale_ip !== undefined || body.ingest_version !== undefined);

const protocol = IngestStatsPayloadSchema.shape.protocol;

const streamKey = z.string().min(1).max(256);
const remoteIp = z.string().max(64).nullable().optional();

/**
 * POST /sessions: authorize a stream key and open a session. A phone's stream
 * comes with the wire id of its live session instead: the phone never has the
 * stream key.
 */
export const openIngestSessionSchema = z.discriminatedUnion("protocol", [
  z.object({ protocol: protocol.exclude(["swl"]), stream_key: streamKey, remote_ip: remoteIp }),
  z.object({ protocol: protocol.extract(["swl"]), live_session_id: wireIdSchema, remote_ip: remoteIp }),
]);
export type OpenIngestSessionInput = z.infer<typeof openIngestSessionSchema>;

/** POST /srt-passphrase */
export const srtPassphraseSchema = z.object({ stream_key: streamKey });

/** POST /sessions/:id/end. An older node gives no reason, and one we don't know counts as none. */
export const endIngestSessionSchema = z.object({
  last_bitrate_kbps: z.number().finite().nonnegative().nullable(),
  reason: ingestSessionEndReasonSchema,
});

/** POST /sessions/:id/privacy-scene. The id as the OBS nodes take it: lower case. */
export const privacySceneSchema = z.object({ scene_uuid: sceneGuardSchema.element });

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
