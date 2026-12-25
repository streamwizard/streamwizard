import type { ReactNode } from "react";
import Link from "next/link";
import { StreamWizardLogo } from "@/components/shared/streamwizard-logo";

const LINK = "underline underline-offset-4 hover:text-foreground";

/** The bare page around the viewer pages. No site menu: people come here from Discord for one thing. */
export function ViewerFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center gap-6 px-4 pt-8 pb-[calc(2rem+var(--cookie-banner-space,0px))] sm:justify-center">
      <StreamWizardLogo width={48} height={48} className="text-foreground" />
      <main className="w-full max-w-md">{children}</main>
      <footer className="flex gap-4 text-sm text-muted-foreground">
        <Link href="/" className={LINK}>
          StreamWizard
        </Link>
        <Link href="/privacy-policy" className={LINK}>
          Privacy policy
        </Link>
      </footer>
    </div>
  );
}
