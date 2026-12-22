import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@/components/auth/auth-shell";
import { requireAdminSession } from "@/lib/auth/admin-session";

export const metadata: Metadata = { title: "Signed in" };

export const dynamic = "force-dynamic";

// Where a sign-in ends that was opened from a page with unsaved work
// (components/shared/sign-in-banner). Opening that page here a second time
// would give two editors on one post.
export default async function SignedInPage() {
  await requireAdminSession();

  return (
    <AuthShell title="You're signed in" description="Go back to your other tab. It picks up where it left off.">
      <p className="text-center text-sm text-muted-foreground">
        You can close this tab, or{" "}
        <Link href="/overview" className="text-foreground underline underline-offset-4">
          go to the dashboard
        </Link>
        .
      </p>
    </AuthShell>
  );
}
