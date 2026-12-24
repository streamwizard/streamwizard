import type { ReactNode } from "react";
import { FaDiscord } from "react-icons/fa";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent, CardHeader } from "@repo/ui/components/ui/card";
import { type ViewerPurpose, VIEWER_START } from "@/server/discord/viewer-link/paths";

/** One question or answer: what the page says, and under it what somebody can do. */
export function ViewerPanel({ title, intro, children }: { title: ReactNode; intro: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <h1 className="text-xl leading-snug font-semibold text-balance wrap-anywhere">{title}</h1>
        <div className="space-y-2 text-sm leading-relaxed wrap-anywhere text-muted-foreground">{intro}</div>
      </CardHeader>
      <CardContent className="space-y-6">{children}</CardContent>
    </Card>
  );
}

/** Leaves for Discord's own screen. A plain link: Next.js would fetch it early, and it starts the visit. */
export function DiscordButton({ purpose, quiet = false, children }: { purpose: ViewerPurpose; quiet?: boolean; children: string }) {
  return (
    <Button asChild variant={quiet ? "outline" : "default"} className="h-11 w-full">
      <a href={VIEWER_START[purpose]}>
        <FaDiscord aria-hidden />
        {children}
      </a>
    </Button>
  );
}
