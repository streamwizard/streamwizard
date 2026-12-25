import type { z } from "zod";
import type { IngestStatsPayloadSchema } from "./streamwizard-events";

type IngestProtocol = z.infer<typeof IngestStatsPayloadSchema>["protocol"];

const INGEST_PROTOCOL_NAMES: Record<IngestProtocol, string> = {
  rtmp: "RTMP",
  srt: "SRT",
  srtla: "SRTLA",
  swl: "StreamWizard Live",
};

/** The name people know an ingest session's `protocol` by. One we don't know yet keeps its own, in capitals. */
export function ingestProtocolName(protocol: string): string {
  return protocol in INGEST_PROTOCOL_NAMES
    ? INGEST_PROTOCOL_NAMES[protocol as IngestProtocol]
    : protocol.toUpperCase();
}
