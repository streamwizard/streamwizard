import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { type AuthHeaderProvider, ServiceSocket } from "@repo/ws-client/service-socket";
import type { Control } from "./control";
import { CONTROL_TYPES, parseControlFrame } from "./feed";

// A handler that breaks on one message tends to break on each: report each reason once an hour.
const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });

/** The engine's consumer connection to ws-server. Reconnects through ServiceSocket. */
export function createControlSocket(url: string, authHeader: AuthHeaderProvider, control: Control) {
  const warned = new Set<string>();
  const socket = new ServiceSocket({
    url,
    query: { role: "consumer", types: CONTROL_TYPES.join(",") },
    authHeader,
    name: "control-feed",
    noCredentialMessage: "no ws-server credential (WS_SERVICE_SIGNING_JWK); Try it, change pushes and camera triggers are off",
    onMessage: (data) => {
      const frame = parseControlFrame(String(data));
      if (!frame.ok) {
        if (!warned.has(frame.reason)) {
          warned.add(frame.reason);
          console.warn(`[control-feed] dropped a malformed frame (${frame.reason})`);
        }
        return;
      }
      if (!frame.event) return;
      const event = frame.event;
      control.handle(event).catch((error) => {
        if (allowReport(`${event.type} ${errorFingerprint(error)}`)) {
          reportError(error, "control.handle", { type: event.type, userId: event.userId });
        }
      });
    },
  });
  return { connect: () => socket.connect(), disconnect: () => socket.disconnect() };
}
