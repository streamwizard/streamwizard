import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { createUserStateService } from "@repo/user-state";
import { createViewerStateService } from "@repo/user-state/viewer";
import { pushToUser } from "@repo/ws-client";
import { env } from "@/lib/env";

/**
 * State services for the saved values. Channel values go through the signed-in
 * user's client (the database keeps them to their own, non-system keys);
 * viewer values are written by the server only, so they use the service role
 * with the user id the action checked. Both push changes to open widgets.
 */

type UserClient = Parameters<typeof createUserStateService>[0]["client"];

export function channelValues(client: UserClient) {
  return createUserStateService({ client, broadcast: pushToUser("streamwizard.user_state", { wsServerUrl: env.WS_SERVER_URL }) });
}

export const viewerValues = createViewerStateService({
  client: supabaseAdmin,
  broadcast: pushToUser("streamwizard.viewer_state", { wsServerUrl: env.WS_SERVER_URL }),
});
