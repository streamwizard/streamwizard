import { reportError } from "@repo/sentry";
import { createClient } from "@repo/supabase/next/server";
import { isTwitchLoginRefused } from "@repo/supabase/queries/twitch/login-refused";
import { TwitchReconnectBanner } from "./twitch-reconnect-banner";

// Rendered inside Suspense, so the dashboard never waits on this read.
export async function TwitchReconnectGate({ userId }: { userId: string }) {
  const refused = await isTwitchLoginRefused(await createClient()).catch((error: unknown) => {
    reportError(error, "twitch-reconnect.read", { userId });
    return false;
  });
  return <TwitchReconnectBanner initialRefused={refused} />;
}
