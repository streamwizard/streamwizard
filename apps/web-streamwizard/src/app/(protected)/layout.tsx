import { SessionProvider } from "@/providers/session-provider";
import { DailyVisit } from "@/components/layout/daily-visit";
import { PreferencesInitializer } from "@/components/layout/preferences-initializer";
import { getSession } from "@/lib/session";
import React from "react";

export default async function layout({ children }: { children: React.ReactNode }) {
  const session = await getSession();

  return (
    <SessionProvider session={session.user}>
      <PreferencesInitializer preferences={session.preferences} />
      <DailyVisit userId={session.user.id} />
      {children}
    </SessionProvider>
  );
}
