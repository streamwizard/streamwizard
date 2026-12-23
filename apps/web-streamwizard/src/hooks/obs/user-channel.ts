import { supabase } from "@repo/supabase/next/client";
import { env } from "@/lib/env";
import type { StatusSocketDeps } from "./status-socket";

/**
 * Dials ws-server for one channel of the signed-in user's own room. The room
 * comes from their Supabase token, so there is no user id to pass.
 */
export function userChannel(channel: string): Pick<StatusSocketDeps, "getToken" | "open"> {
  return {
    getToken: async () => (await supabase.auth.getSession()).data.session?.access_token ?? null,
    open: (token) =>
      new WebSocket(
        `${env.NEXT_PUBLIC_WS_SERVER_URL}/ws?role=subscriber&token=${encodeURIComponent(token)}&channels=${channel}`,
      ),
  };
}
