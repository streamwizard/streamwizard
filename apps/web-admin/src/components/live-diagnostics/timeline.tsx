"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check } from "lucide-react";
import { Badge } from "@repo/ui/components/ui/badge";
import { Button } from "@repo/ui/components/ui/button";
import { Toggle } from "@repo/ui/components/ui/toggle";
import { LocalTime } from "@/components/live-diagnostics/local-time";
import { ShortId } from "@/components/live-diagnostics/short-id";
import {
  defaultFilters,
  filterCounts,
  filterTimeline,
  TIMELINE_FILTERS,
  type TimelineFilter,
  type TimelineItem,
  type TimelineSource,
} from "@/lib/live-diagnostics/timeline";

// The bundle's timeline (SWIRL-506): server events and the phone's important
// event-log lines on one list, newest last, with filter chips.

const SOURCE_LABELS: Record<TimelineSource, string> = { phone: "Phone", ingest: "Ingest", switcher: "Switcher", obs: "OBS", api: "API" };

/** One event: time, source, a problem badge with its word, the text, the session. */
export function TimelineRow({ item }: { item: TimelineItem }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2 text-sm [contain-intrinsic-size:auto_2.5rem] [content-visibility:auto]">
      <LocalTime ms={item.timeMs} format="seconds" className="font-mono text-xs text-muted-foreground tabular-nums" />
      <Badge variant="outline" className="w-16 justify-center">
        {SOURCE_LABELS[item.source]}
      </Badge>
      {item.problem && (
        <Badge variant="destructive">
          <AlertTriangle aria-hidden />
          Problem
        </Badge>
      )}
      <span className={item.source === "phone" ? "font-mono text-xs break-all" : "break-words"}>{item.title}</span>
      {item.detail && <span className="text-muted-foreground break-all">{item.detail}</span>}
      {item.sessionId && <ShortId id={item.sessionId} label="session id" className="text-muted-foreground" />}
    </li>
  );
}

export function Timeline({ items }: { items: TimelineItem[] }) {
  const [active, setActive] = useState<Set<TimelineFilter>>(() => defaultFilters(items));
  const counts = useMemo(() => filterCounts(items), [items]);
  const shown = useMemo(() => filterTimeline(items, active), [items, active]);
  const listRef = useRef<HTMLUListElement>(null);

  // Newest last: start at the bottom, and again after a filter change.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [shown]);

  const toggle = (filter: TimelineFilter, on: boolean) =>
    setActive((current) => {
      const next = new Set(current);
      if (on) next.add(filter);
      else next.delete(filter);
      return next;
    });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show only">
        {TIMELINE_FILTERS.map((f) => {
          const on = active.has(f.value);
          return (
            <Toggle
              key={f.value}
              variant="outline"
              size="sm"
              pressed={on}
              onPressedChange={(value) => toggle(f.value, value)}
              className="h-11 px-3 md:h-8"
            >
              {on ? <Check aria-hidden /> : f.value === "problems" ? <AlertTriangle aria-hidden /> : null}
              {f.label}
              <span className="text-muted-foreground tabular-nums">{counts[f.value]}</span>
            </Toggle>
          );
        })}
        {active.size > 0 && (
          <Button variant="ghost" size="sm" className="h-11 md:h-8" onClick={() => setActive(new Set())}>
            Show all
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {active.size === 0 ? `All ${items.length} events` : `${shown.length} of ${items.length} events`}, newest last. Phone times are placed from the
        phone&apos;s clock, so they can be a few seconds off.
      </p>
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No events here.</p>
      ) : (
        <ul ref={listRef} tabIndex={0} className="max-h-[70vh] divide-y overflow-y-auto rounded-md border" aria-label="Timeline">
          {shown.map((item, i) => (
            <TimelineRow key={`${item.timeMs}-${i}`} item={item} />
          ))}
        </ul>
      )}
    </div>
  );
}
