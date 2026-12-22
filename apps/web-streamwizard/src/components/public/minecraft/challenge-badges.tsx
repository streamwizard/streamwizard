import { Puzzle, Server } from "lucide-react";
import type { ChallengeLoader } from "@repo/cms";
import { LOADER_LABELS } from "@/lib/cms/challenge";
import { cn } from "@/lib/utils";

// The small labels on challenge cards and pages. Square-cornered on purpose:
// the one place the site's 10px radius gives way to something blockier.

const CHIP =
  "inline-flex h-6 items-center gap-1.5 rounded-xs border px-2 text-xs font-medium whitespace-nowrap [&_svg]:size-3.5 [&_svg]:shrink-0";

const LOADER_ICONS = { paper: Server, fabric: Puzzle } as const;

/** "Paper plugin" or "Fabric mod": where the jar goes. */
export function LoaderBadge({ loader, className }: { loader: ChallengeLoader; className?: string }) {
  const Icon = LOADER_ICONS[loader];
  return (
    <span className={cn(CHIP, "border-foreground/[0.1] bg-foreground/[0.04] text-foreground/85", className)}>
      <Icon aria-hidden />
      {LOADER_LABELS[loader]}
    </span>
  );
}

/** Four squares, the smallest possible block. Decorative. */
function PixelGlyph({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 4 4" className={cn("size-3 shrink-0", className)} shapeRendering="crispEdges">
      <rect width="2" height="2" fill="currentColor" />
      <rect x="2" width="2" height="2" fill="currentColor" opacity="0.55" />
      <rect y="2" width="2" height="2" fill="currentColor" opacity="0.35" />
      <rect x="2" y="2" width="2" height="2" fill="currentColor" opacity="0.8" />
    </svg>
  );
}

/** "Minecraft 26.4.1". Nothing when the version isn't set. */
export function MinecraftBadge({ version, className }: { version: string; className?: string }) {
  if (!version) return null;
  return (
    <span className={cn(CHIP, "border-foreground/[0.1] bg-foreground/[0.04] text-foreground/85 tabular-nums", className)}>
      <PixelGlyph className="text-[var(--color-three)]" />
      Minecraft {version}
    </span>
  );
}

/** A prerelease: it works, but it might still change. */
export function BetaBadge({ className }: { className?: string }) {
  return <span className={cn(CHIP, "border-purple-400/40 bg-purple-400/[0.1] text-foreground dark:text-purple-100", className)}>Beta</span>;
}
