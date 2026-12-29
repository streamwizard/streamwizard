"use client";

import { cn } from "@repo/ui";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/dashboard/commands", label: "Commands" },
  { href: "/dashboard/commands/timers", label: "Timers" },
  { href: "/dashboard/commands/quotes", label: "Quotes" },
  { href: "/dashboard/commands/queue", label: "Queue" },
];

/** What chat can do with the bot, a page for each. They share one item in the sidebar. */
export function CommandsTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Commands, timers, quotes and queue" className="flex gap-6 border-b">
      {TABS.map(({ href, label }) => {
        const isOpen = pathname === href;
        return (
          <Link
            key={href}
            href={href}
            aria-current={isOpen ? "page" : undefined}
            className={cn(
              "text-muted-foreground hover:text-foreground -mb-px flex h-11 items-center border-b-2 border-transparent text-sm font-medium md:h-10",
              isOpen && "border-foreground text-foreground",
            )}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
