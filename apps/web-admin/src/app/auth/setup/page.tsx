import { redirect } from "next/navigation";
import { getAdminInventory } from "@/lib/auth/admin-session";
import { adminReturnPath, withReturnPath } from "@/lib/auth/return-path";
import { AuthShell } from "@/components/auth/auth-shell";
import { SecuritySetup } from "@/components/auth/security-setup";

export const dynamic = "force-dynamic";

interface SetupPageProps {
  searchParams: Promise<{ next?: string | string[] }>;
}

// Forced enrolment for admins with no second factor yet. Outside the
// (monitor) group so it doesn't hit the gate it exists to satisfy.
export default async function SetupPage({ searchParams }: SetupPageProps) {
  const returnPath = adminReturnPath((await searchParams).next);
  const { session, redirect: to } = await getAdminInventory();
  if (!session) redirect(withReturnPath(to, returnPath));
  if (session.strong) redirect(returnPath ?? "/overview");
  if (session.totpFactors.length > 0) redirect(withReturnPath("/auth/verify", returnPath));

  return (
    <AuthShell
      title="Protect your admin account"
      description="Set up an authenticator app before using the dashboard. You'll enter a code from it after each Twitch sign-in."
      email={session.email}
    >
      <SecuritySetup returnPath={returnPath} />
    </AuthShell>
  );
}
