import { createSentryTunnelRoute } from "@sentry/nextjs/tunnel";
import { env } from "@/lib/env";

// Browser errors come in on /monitoring (tunnelRoute in next.config.ts), which
// the SDK points here because this file exists. Sentry gets the event and
// nothing else of the request: no cookies and no headers.
export const { POST } = createSentryTunnelRoute({ allowedDsns: [env.NEXT_PUBLIC_SENTRY_DSN ?? ""] });
