"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { discordServerPath, DISCORD_TABS } from "@/lib/discord/tabs";
import { cn } from "@/lib/utils";

/** The pages of one server, in a row that scrolls sideways where they don't fit. Hidden while there is only one. */
export function ServerTabs({ guildId }: { guildId: string }) {
  const current = useSelectedLayoutSegment() ?? "";
  const row = useRef<HTMLElement>(null);
  const active = useRef<HTMLAnchorElement>(null);

  // Puts the open tab in the middle of the row. Not scrollIntoView: that can move the page too.
  useEffect(() => {
    if (!row.current || !active.current) return;
    const middle = active.current.offsetLeft - row.current.offsetLeft + active.current.offsetWidth / 2;
    row.current.scrollLeft = middle - row.current.clientWidth / 2;
  }, [current]);

  if (DISCORD_TABS.length < 2) return null;

  return (
    <nav
      ref={row}
      aria-label="Server pages"
      className={cn(
        "flex max-w-full overflow-x-auto border-b [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        // Fades out at the end, so it shows that there is more. The empty end keeps the last tab out of it.
        "max-xl:[mask-image:linear-gradient(to_right,black_calc(100%-3rem),transparent)] max-xl:after:w-12 max-xl:after:shrink-0 max-xl:after:content-['']",
      )}
    >
      {DISCORD_TABS.map(({ segment, label }) => (
        <Link
          key={segment}
          ref={segment === current ? active : undefined}
          href={discordServerPath(guildId, segment)}
          aria-current={segment === current ? "page" : undefined}
          data-record="true"
          className={cn(
            "focus-visible:ring-ring/50 inline-flex h-11 shrink-0 items-center rounded-t-md border-b-2 px-2.5 text-sm whitespace-nowrap transition-colors focus-visible:ring-[3px] focus-visible:outline-none focus-visible:ring-inset md:h-10",
            segment === current ? "border-primary text-foreground font-medium" : "text-muted-foreground hover:text-foreground border-transparent",
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
