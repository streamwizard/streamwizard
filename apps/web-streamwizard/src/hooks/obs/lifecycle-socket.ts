import { z } from "zod";
import { type ObsInstanceLifecyclePayload, ObsInstanceLifecyclePayloadSchema } from "@repo/schemas/streamwizard-events";
import { type StatusSocketDeps, connectStatusSocket } from "./status-socket";

export const LIFECYCLE_CHANNEL = "streamwizard.obs_instance_lifecycle";

const frameSchema = z.object({ type: z.literal(LIFECYCLE_CHANNEL), payload: ObsInstanceLifecyclePayloadSchema });

export interface LifecycleSocketDeps extends Omit<StatusSocketDeps, "onMessage" | "onConnected"> {
  onEvent: (payload: ObsInstanceLifecyclePayload) => void;
  /** Connected on a later dial than the first: events in between are lost, so look again. */
  onReconnected: () => void;
}

/** Listens for container starts, stops and crashes; the returned function stops it. */
export function connectLifecycleSocket({ onEvent, onReconnected, getToken, ...deps }: LifecycleSocketDeps): () => void {
  let dials = 0;
  return connectStatusSocket({
    ...deps,
    getToken: () => {
      dials++;
      return getToken();
    },
    onConnected: (connected) => {
      if (connected && dials > 1) onReconnected();
    },
    onMessage: (data) => {
      let frame: unknown;
      try {
        frame = JSON.parse(data);
      } catch {
        return; // not one of ours
      }
      const parsed = frameSchema.safeParse(frame);
      if (parsed.success) onEvent(parsed.data.payload);
    },
  });
}
