import Link from "next/link";
import { cn } from "@/lib/utils";

const linkClass = "underline underline-offset-4 hover:text-foreground";

/** The age and terms line that sits right under a Twitch sign-in button. */
export function SignInNotice({ className }: { className?: string }) {
  return (
    <p className={cn("text-center text-xs text-muted-foreground", className)}>
      By signing in you confirm you&apos;re 16 or older and agree to the{" "}
      <Link href="/terms-of-service" className={linkClass}>
        Terms
      </Link>{" "}
      and{" "}
      <Link href="/privacy-policy" className={linkClass}>
        Privacy Policy
      </Link>
      .
    </p>
  );
}
