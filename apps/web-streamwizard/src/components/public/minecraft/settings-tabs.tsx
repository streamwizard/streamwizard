"use client";

import type { ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@repo/ui/components/ui/tabs";

// The category switcher of the Settings section. Only the switching runs on
// the client: the panels are rendered on the server and passed in. Every
// panel stays in the HTML (hidden when not selected), so search engines and
// AI tools read all settings, not just the first category.

export interface SettingsTab {
  value: string;
  label: string;
  count: number;
  panel: ReactNode;
}

const TRIGGER =
  "h-9 flex-none gap-2 rounded-xs border border-foreground/[0.1] bg-foreground/[0.03] px-3 text-sm font-medium text-muted-foreground " +
  "hover:border-foreground/[0.2] hover:text-foreground dark:text-muted-foreground dark:hover:text-foreground " +
  "focus-visible:border-foreground/[0.1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:ring-0 " +
  "data-[state=active]:border-foreground/60 data-[state=active]:bg-[var(--color-three)]/[0.14] data-[state=active]:text-foreground " +
  "dark:data-[state=active]:border-[var(--color-three)]/60 dark:data-[state=active]:bg-[var(--color-three)]/[0.14] " +
  "group-data-[variant=default]/tabs-list:data-[state=active]:shadow-[inset_2px_2px_0_rgb(255_255_255/0.08),inset_-2px_-2px_0_rgb(0_0_0/0.3)]";

export function SettingsTabs({ tabs, label }: { tabs: SettingsTab[]; label: string }) {
  return (
    <Tabs defaultValue={tabs[0]?.value} className="gap-5">
      {/* Scrolls sideways on a phone instead of wrapping into a wall of chips. */}
      <div className="-mx-4 overflow-x-auto px-4 pb-1 [scrollbar-width:thin] sm:mx-0 sm:px-0">
        <TabsList aria-label={label} className="h-auto w-max justify-start gap-2 bg-transparent p-0">
          {tabs.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value} className={TRIGGER}>
              {tab.label}
              <span aria-hidden className="font-mono text-xs tabular-nums text-muted-foreground">
                {tab.count}
              </span>
              <span className="sr-only">, {tab.count === 1 ? "1 setting" : `${tab.count} settings`}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {tabs.map((tab) => (
        <TabsContent
          key={tab.value}
          value={tab.value}
          forceMount
          className="min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring data-[state=inactive]:hidden"
        >
          {tab.panel}
        </TabsContent>
      ))}
    </Tabs>
  );
}
