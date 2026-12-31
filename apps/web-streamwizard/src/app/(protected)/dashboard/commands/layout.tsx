import { createClient } from "@repo/supabase/next/server";
import { getTwitchProfile } from "@repo/supabase/queries/users/user";
import { type ReactNode, Suspense } from "react";
import { TestChat } from "@/components/commands/test-chat";
import { CommandsTabs } from "@/components/layout/commands-tabs";
import { orNull } from "@/lib/or-null";

async function OwnTestChat() {
  const profile = await orNull(getTwitchProfile(await createClient()), "commands.test-chat");
  const login = profile?.twitch_username?.trim().toLowerCase();
  // It goes in an address, so only what a Twitch name can be.
  return login && /^\w+$/.test(login) ? <TestChat login={login} /> : null;
}

export default function CommandsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="group/commands mx-auto w-full max-w-7xl space-y-6 pb-20">
      <CommandsTabs />
      {children}
      <Suspense>
        <OwnTestChat />
      </Suspense>
    </div>
  );
}
