import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PixelGlyph } from "./challenge-badges";

// The headings of a challenge page's own sections, with the pixel glyph in
// front. "act" is one step up, for "Run it on your server", the part that
// holds Commands and Settings.

export const CHALLENGE_ANCHORS = {
  screenshots: "challenge-screenshots",
  run: "challenge-run",
  commands: "challenge-commands",
  settings: "challenge-settings",
};

export function SectionHeading({
  id,
  as: Tag = "h2",
  size = "section",
  children,
}: {
  id: string;
  as?: "h2" | "h3";
  size?: "section" | "act";
  children: ReactNode;
}) {
  return (
    <Tag
      id={id}
      className={cn(
        "flex scroll-mt-24 items-center gap-3 font-semibold tracking-tight text-balance",
        size === "act" ? "text-3xl" : "text-2xl",
      )}
    >
      <PixelGlyph className={cn("text-[var(--color-three)]", size === "act" ? "size-4" : "size-3.5")} />
      {children}
    </Tag>
  );
}
