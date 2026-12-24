import { z } from "zod";
import { IngestStatsPayloadSchema } from "@repo/schemas/streamwizard-events";
import { claimToken, ipv4, mbCount, selfReportedIp, tailnetIpv4 } from "@/lib/node-schemas";

// Bodies an ingest node sends to /api/ingest-nodes/*. A node never names a
// user or its own node id: rest-api takes the node from its API key and the
// user from the stream key or the session row. Unlisted keys are stripped,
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

/** PATCH /me: the node reports its Tailscale IP once it has joined (`tailscale ip -4`). */
export const patchIngestNodeMeSchema = z.object({ tailscale_ip: feedAddress });

const protocol = IngestStatsPayloadSchema.shape.protocol;

/** POST /sessions: authorize a stream key and open a session. */
export const openIngestSessionSchema = z.object({
  protocol,
  stream_key: z.string().min(1).max(256),
  remote_ip: z.string().max(64).nullable().optional(),
});
export type OpenIngestSessionInput = z.infer<typeof openIngestSessionSchema>;

/** POST /sessions/:id/end */
export const endIngestSessionSchema = z.object({
  last_bitrate_kbps: z.number().finite().nonnegative().nullable(),
});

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
