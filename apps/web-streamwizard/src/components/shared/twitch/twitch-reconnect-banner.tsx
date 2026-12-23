"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { KeyRound } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui";
import { supabase } from "@repo/supabase/next/client";
import { isTwitchLoginRefused } from "@repo/supabase/queries/twitch/login-refused";
import { TwitchConnectButton } from "./twitch-scope-banner";

const RECHECK_MS = 2 * 60_000;

/**
 * Shown while Twitch refuses the streamer's stored login. The dashboard's
 * layout stays mounted from page to page, so an open tab asks again every two
 * minutes and when it comes back into view (they may have signed in in
 * another one).
 */
export function TwitchReconnectBanner({ initialRefused }: { initialRefused: boolean }) {
  const [refused, setRefused] = useState(initialRefused);
  const pathname = usePathname();

  useEffect(() => {
    const check = () => {
      if (document.hidden) return;
      // Without an answer, what it showed stays.
      isTwitchLoginRefused(supabase).then(setRefused, () => {});
    };
    const timer = setInterval(check, RECHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  if (!refused) return null;

  return (
    <Alert variant="destructive" className="mb-4">
      <KeyRound className="h-4 w-4" />
      <AlertTitle>Connect Twitch again</AlertTitle>
      <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <span>
          Twitch no longer accepts your StreamWizard login, so your alerts, chat and workflows can stop. This happens after
          you change your Twitch password, for example. Your overlays and settings are still here.
        </span>
        <TwitchConnectButton feature="base" next={pathname} label="Connect Twitch" className="shrink-0" />
      </AlertDescription>
    </Alert>
  );
}
