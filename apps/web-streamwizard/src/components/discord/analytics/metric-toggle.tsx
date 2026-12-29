"use client";

import { ToggleGroup, ToggleGroupItem } from "@repo/ui";
import type { Metric } from "@/lib/discord/analytics/numbers";

/** What a list or grid is about. `label` says which one, for a screen reader. */
export function MetricToggle({ value, onChange, label }: { value: Metric; onChange(metric: Metric): void; label: string }) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      aria-label={label}
      value={value}
      onValueChange={(next) => next && onChange(next as Metric)}
    >
      <ToggleGroupItem value="messages" className="h-11 px-3 md:h-8">
        Messages
      </ToggleGroupItem>
      <ToggleGroupItem value="voice" className="h-11 px-3 md:h-8">
        Voice
      </ToggleGroupItem>
    </ToggleGroup>
  );
}
