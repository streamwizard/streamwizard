import { createClient } from "@repo/supabase/next/server";
import { DeleteAccountSection } from "@/components/settings/delete-account-section";
import { RequestDataSection } from "@/components/settings/request-data-section";
import { SignInMethodsSection } from "@/components/settings/sign-in-methods-section";
import { resolveBroadcasterId } from "@/lib/auth";
import { getSessionUser } from "@/lib/session";
import { toSignInMethods } from "@/lib/settings/sign-in-methods";

export default async function AccountSettingsPage() {
  // Not getAuthContext: this page also has to open without a Twitch link, so a
  // deletion that stopped halfway can be finished here.
  const [supabase, user] = await Promise.all([createClient(), getSessionUser()]);
  const broadcasterId = await resolveBroadcasterId(supabase, user);

  return (
    <div className="w-full max-w-2xl space-y-6">
      <SignInMethodsSection methods={toSignInMethods(user.identities ?? [], broadcasterId)} />
      <RequestDataSection />
      <DeleteAccountSection />
    </div>
  );
}
