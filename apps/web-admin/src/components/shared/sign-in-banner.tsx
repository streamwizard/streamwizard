import { Button } from "@repo/ui";
import type { SignInProblem } from "@/lib/auth/sign-in-problem";

const LEAD: Record<SignInProblem, string> = {
  "signed-out": "You're signed out.",
  verify: "Your sign-in needs a code from your authenticator app.",
  "no-access": "This account doesn't have admin access.",
  unavailable: "Can't check your sign-in right now.",
};

/** Why saving stopped, and the way back. `safe` says where the unsaved text is, only if that is true. */
export function SignInBanner({ problem, safe }: { problem: SignInProblem; safe?: string }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <p className="min-w-0 flex-1">
        <span className="font-medium">{LEAD[problem]}</span> {safe}{" "}
        {problem === "unavailable" ? "We'll keep trying." : "Sign in again to keep saving."}
      </p>
      {problem !== "unavailable" && (
        <Button size="sm" className="h-11 md:h-8" asChild>
          {/* A new tab, so this page and its text stay as they are. */}
          <a href="/login?next=/signed-in" target="_blank" rel="noreferrer">
            Sign in
          </a>
        </Button>
      )}
    </div>
  );
}
