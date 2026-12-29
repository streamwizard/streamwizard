"use client";

import { useEffect, useRef } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { themesByCategory } from "@repo/discord-message";
import { Badge } from "../ui/badge";
import { cn } from "../../lib/utils";
import type { BuilderTheme } from "./types";

interface ThemePanelProps {
  themes: BuilderTheme[];
  selectedId: string;
  disabled?: boolean;
  onSelect: (theme: BuilderTheme) => void;
  onLockedClick?: (theme: BuilderTheme) => void;
}

const SCROLL_STEP = 320;

/**
 * Stays in view while the message under it is long, so the change can be seen. A phone has no room for that.
 * With room for more, its settings stand next to it and this scrolls away.
 */
export function ThemePanel({ themes, selectedId, disabled, onSelect, onLockedClick }: ThemePanelProps) {
  const groups = themesByCategory(themes) as [string, BuilderTheme[]][];
  const strip = useRef<HTMLDivElement>(null);
  const scroll = (by: number) => strip.current?.scrollBy({ left: by, behavior: "smooth" });

  // A template or a saved message can come with a theme that is out of sight.
  useEffect(() => {
    const box = strip.current;
    const chosen = box?.querySelector('[aria-pressed="true"]');
    if (!box || !chosen) return;
    const around = box.getBoundingClientRect();
    const at = chosen.getBoundingClientRect();
    if (at.left < around.left || at.right > around.right) box.scrollBy({ left: at.left - around.left - (around.width - at.width) / 2 });
  }, [selectedId]);

  const arrow = (direction: -1 | 1) => (
    <button
      type="button"
      // The strip scrolls to a theme by itself when a keyboard gets there.
      tabIndex={-1}
      aria-hidden
      onClick={() => scroll(direction * SCROLL_STEP)}
      className="flex h-11 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:hidden"
    >
      {direction < 0 ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
    </button>
  );

  return (
    <section
      aria-labelledby="message-builder-themes"
      className="top-2 z-20 min-w-0 rounded-lg border bg-popover text-popover-foreground shadow-sm sm:sticky @4xl/builder:static @4xl/builder:border-0 @4xl/builder:bg-transparent @4xl/builder:shadow-none"
    >
      <h3 id="message-builder-themes" className="px-3 pt-2 text-sm font-medium @4xl/builder:p-0">
        Theme
      </h3>
      <div className="flex items-center gap-1 p-2 pt-1.5 @4xl/builder:px-0 @4xl/builder:pb-0">
        {arrow(-1)}
        <div
          ref={strip}
          className="relative flex min-w-0 flex-1 gap-2 overflow-x-auto p-0.5 [scrollbar-width:none]"
        >
          {groups.map(([category, items]) => (
            <div key={category} className="shrink-0">
              <h4 className="sr-only">{category}</h4>
              <ul className="flex gap-2">
                {items.map((theme) => {
                  const selected = theme.id === selectedId;
                  return (
                    <li key={theme.id}>
                      <button
                        type="button"
                        disabled={disabled}
                        aria-pressed={selected}
                        aria-label={`${theme.name} theme${theme.animated ? ", animated" : ""}${theme.locked ? `, ${theme.locked}` : ""}`}
                        onClick={() => (theme.locked ? onLockedClick?.(theme) : onSelect(theme))}
                        className={cn(
                          "relative block h-11 w-28 overflow-hidden rounded-md outline-2 outline-offset-1 outline-transparent transition-[outline-color,transform]",
                          "hover:outline-primary/60 focus-visible:outline-ring active:scale-[0.98] disabled:opacity-60",
                          selected && "outline-primary",
                        )}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element -- bundled theme art */}
                        <img src={theme.imageUrl} alt="" loading="lazy" className={cn("size-full object-cover", theme.locked && "opacity-60")} />
                        <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/80 to-transparent px-1.5 pb-0.5 pt-4 text-left text-xs font-medium text-white">
                          {theme.name}
                        </span>
                        <span className="absolute right-1 top-1 flex gap-1">
                          {theme.animated && <Badge className="bg-black/70 px-1 text-[10px] text-white">GIF</Badge>}
                          {theme.locked && (
                            <Badge variant="secondary" className="px-1 text-[10px]">
                              {theme.locked}
                            </Badge>
                          )}
                        </span>
                        {selected && (
                          <span className="absolute left-1 top-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                            <Check className="size-3" />
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        {arrow(1)}
      </div>
    </section>
  );
}
