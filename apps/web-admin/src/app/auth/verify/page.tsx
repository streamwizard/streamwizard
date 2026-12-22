import { redirect } from "next/navigation";
import { getAdminInventory } from "@/lib/auth/admin-session";
import { adminReturnPath, withReturnPath } from "@/lib/auth/return-path";
import { AuthShell } from "@/components/auth/auth-shell";
import { VerifyPanel } from "@/components/auth/verify-panel";

export const dynamic = "force-dynamic";

interface VerifyPageProps {
  searchParams: Promise<{ next?: string | string[] }>;
}

// Second step after Twitch. Outside the (monitor) group so it doesn't hit the
// gate it exists to satisfy.
export default async function VerifyPage({ searchParams }: VerifyPageProps) {
  const returnPath = adminReturnPath((await searchParams).next);
  const { session, redirect: to } = await getAdminInventory();
  if (!session) redirect(withReturnPath(to, returnPath));
  if (session.strong) redirect(returnPath ?? "/overview");

  const totpFactorId = session.totpFactors[0]?.id;
  if (!totpFactorId) redirect(withReturnPath("/auth/setup", returnPath));

  return (
    <AuthShell
      title="One more step"
      description="Confirm it's you with your authenticator app."
      email={session.email}
    >
      <VerifyPanel totpFactorId={totpFactorId} returnPath={returnPath} />
    </AuthShell>
  );
}
