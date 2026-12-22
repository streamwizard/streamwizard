import { cn } from "@/lib/utils";
import { Compass, Newspaper, Pickaxe, type LucideIcon } from "lucide-react";
import type { ContentType } from "@repo/cms";
import { litBlocks } from "@/lib/minecraft/pixels";

// The cover of a post without one: a dark surface with the brand glow behind
// it (branding.md: the gradient is a glow, never a fill), the type's icon and
// the category. Decorative; the card's title says what the post is. A
// Minecraft challenge swaps the line grid for a few lit blocks.

const GLOWS = [
  "radial-gradient(70% 90% at 15% 0%, color-mix(in oklab, var(--color-three) 38%, transparent), transparent 70%), radial-gradient(60% 80% at 100% 100%, color-mix(in oklab, var(--color-two) 18%, transparent), transparent 70%)",
  "radial-gradient(70% 90% at 85% 0%, color-mix(in oklab, var(--color-three) 34%, transparent), transparent 70%), radial-gradient(60% 80% at 0% 100%, color-mix(in oklab, var(--color-one) 16%, transparent), transparent 70%)",
  "radial-gradient(80% 100% at 50% 110%, color-mix(in oklab, var(--color-three) 40%, transparent), transparent 70%), radial-gradient(50% 70% at 100% 0%, color-mix(in oklab, var(--color-two) 14%, transparent), transparent 70%)",
];

/** Same post, same glow: a cheap stable hash of its id. */
function glowFor(seed: string): string {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return GLOWS[hash % GLOWS.length]!;
}

const LOOKS: Record<ContentType, { icon: LucideIcon; background: "lines" | "blocks" }> = {
  blog: { icon: Newspaper, background: "lines" },
  guide: { icon: Compass, background: "lines" },
  challenge: { icon: Pickaxe, background: "blocks" },
};

const BLOCK_COLS = 16;
const BLOCK_ROWS = 9;
const BLOCK_OPACITY = { 1: 0.05, 2: 0.1, 3: 0.18 } as const;

/** A 16:9 grid of square cells with a seeded handful of them lit. */
function BlockField({ seed }: { seed: string }) {
  return (
    <svg
      viewBox={`0 0 ${BLOCK_COLS} ${BLOCK_ROWS}`}
      preserveAspectRatio="xMidYMid slice"
      shapeRendering="crispEdges"
      className="absolute inset-0 size-full [mask-image:radial-gradient(ellipse_at_center,black,transparent_80%)]"
    >
      {litBlocks(seed, BLOCK_COLS, BLOCK_ROWS, 22).map((block) => (
        <rect
          key={`${block.x}-${block.y}`}
          x={block.x}
          y={block.y}
          width="1"
          height="1"
          fill="white"
          opacity={BLOCK_OPACITY[block.shade]}
        />
      ))}
    </svg>
  );
}

export function ContentCoverFallback({
  seed,
  type,
  label,
  className,
}: {
  seed: string;
  type: ContentType;
  label: string | null;
  className?: string;
}) {
  const { icon: Icon, background } = LOOKS[type];
  return (
    <div
      aria-hidden
      className={cn("relative overflow-hidden bg-neutral-950", className)}
      style={{ backgroundImage: glowFor(seed) }}
    >
      {background === "blocks" ? (
        <BlockField seed={seed} />
      ) : (
        <div className="absolute inset-0 bg-[linear-gradient(to_right,rgb(255_255_255/0.035)_1px,transparent_1px),linear-gradient(to_bottom,rgb(255_255_255/0.035)_1px,transparent_1px)] bg-[size:28px_28px] [mask-image:radial-gradient(ellipse_at_center,black,transparent_75%)]" />
      )}
      <Icon
        strokeWidth={1.25}
        className="absolute right-[8%] top-1/2 size-[38%] max-h-28 max-w-28 -translate-y-1/2 text-white/[0.14] transition-transform duration-500 group-hover:scale-105 motion-reduce:transition-none"
      />
      {label && (
        <p className="absolute bottom-4 left-5 font-mono text-[11px] uppercase tracking-widest text-white/60">{label}</p>
      )}
    </div>
  );
}
