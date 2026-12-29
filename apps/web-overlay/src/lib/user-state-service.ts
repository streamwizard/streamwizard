import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { createUserStateService } from "@repo/user-state";
import { pushToUser } from "@repo/ws-client";
import { env } from "./env";

/**
 * The widget route's user-state service. Web-overlay holds no bot socket, so
 * pushes go over ws-server's /internal/broadcast HTTP endpoint — the same
 * server-to-server path rest-api uses for user state. Best-effort by
 * design (the service already treats broadcast failures as log-and-continue);
 * without WS_SERVICE_SIGNING_JWK there is no live push, which ws-client reports.
 */
export const userStateService = createUserStateService({
  client: supabaseAdmin,
  broadcast: pushToUser("streamwizard.user_state", { wsServerUrl: env.WS_SERVER_URL }),
});
