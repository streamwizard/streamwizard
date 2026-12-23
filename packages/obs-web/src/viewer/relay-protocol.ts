import { type RelayMessage, relayMessageSchema } from "@repo/obs-node-contract/viewer-relay";

interface MessageEventLike {
  data: unknown;
  origin: string;
  source: unknown;
}

/**
 * A message from the relay in our frame, or null. Only the node's origin
 * (from the trusted viewer URL, never the query string) and the frame's own
 * window count; everything is parsed before use.
 */
export function parseRelayMessage(
  event: MessageEventLike,
  expected: { origin: string; source: unknown },
): RelayMessage | null {
  if (expected.source == null || event.source !== expected.source || event.origin !== expected.origin) return null;
  const parsed = relayMessageSchema.safeParse(event.data);
  return parsed.success ? parsed.data : null;
}
