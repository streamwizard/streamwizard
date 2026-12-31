"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

export type DemoChatLine = {
  id: string | number;
  name: string;
  text: string;
  /** Twitch's name color. The bot and "you" have their own. */
  color?: string;
  /** What Twitch itself says, like a raid: no name in front. */
  isNotice?: boolean;
};

export const BOT = { name: "StreamWizard", color: "#b89dff" } as const;
export const YOU = { name: "you", color: "#7dd3fc" } as const;

/** A Twitch chat in a demo. It follows the newest line, and reads new ones out to a screen reader. */
export function DemoChat({ lines, className }: { lines: readonly DemoChatLine[]; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const newest = lines.at(-1)?.id;

  // Scrolls the box itself: scrollIntoView would move the page too.
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [newest]);

  return (
    <div ref={box} role="log" aria-label="Demo chat" tabIndex={0} className={cn("overflow-y-auto overscroll-contain p-4 text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-purple-300/70", className)}>
      <div className="flex min-h-full flex-col justify-end gap-2">
        {lines.map(({ id, name, text, color, isNotice }) =>
          isNotice ? (
            <p key={id} className="rounded-md border-l-2 border-[#9146FF] bg-[#9146FF]/10 px-3 py-1.5 text-foreground">
              {text}
            </p>
          ) : (
            <p key={id} className="[overflow-wrap:anywhere]">
              <span className="font-semibold" style={{ color }}>
                {name}
              </span>
              <span className="text-muted-foreground">: </span>
              {text}
            </p>
          ),
        )}
      </div>
    </div>
  );
}
