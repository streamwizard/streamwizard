"use client";

import { User } from "@supabase/supabase-js";
import { hasGrantedConsent, identifyUser, isInternalEmail, onConsentGranted } from "@repo/posthog";
import { setSentryUser } from "@/lib/tracking/sentry-user";
import React, { createContext, useContext, useEffect } from "react";

export const SessionContext = createContext<User | null>(null);

interface Props {
  children: React.ReactNode;
  session: User | null;
}

// session Provider component
export const SessionProvider = ({ children, session }: Props) => {
  useEffect(() => {
    if (!session) return;
    // Only what an insight can use. The account id is the link, the Twitch id
    // and display name make a person readable in the PostHog UI. The email
    // address isn't sent from here: the server puts it on the profile, for our
    // emails (track.ts). The "Internal / Test users" cohort matches this flag.
    const isInternal = isInternalEmail(session.email);
    const identify = () =>
      identifyUser(session.id, {
        name: session.user_metadata.full_name,
        twitch_id: session.user_metadata.sub,
        ...(isInternal ? { $internal_or_test_user: true } : {}),
      });
    // Identify only once analytics is accepted: while consent is pending the
    // SDK drops $identify outright, and opt_in_capturing() then wipes
    // persistence, so an early identify is lost rather than delayed. Listen
    // for the grant so a user who accepts after this layout mounted is
    // linked without a full reload. Logout unlinks via resetUser().
    if (hasGrantedConsent()) identify();
    return onConsentGranted(identify);
  }, [session]);

  // Leaving the signed-in pages takes the user off again. That covers every way
  // out: logging out, an expired session and a deleted account.
  const userId = session?.id ?? null;
  useEffect(() => {
    setSentryUser(userId);
    return () => setSentryUser(null);
  }, [userId]);

  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
};

// Custom hook to use the session context
export const useSession = () => {
  const context = useContext(SessionContext);
  if (!context) {
    throw new Error("use session must be used within a sessionProvider");
  }
  return context;
};
