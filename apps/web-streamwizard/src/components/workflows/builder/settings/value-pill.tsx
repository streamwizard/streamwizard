"use client";

import { cn } from "@repo/ui";
import { parseTemplate, type TemplateSegment } from "./template-segments";

/** The pill a value shows as: in the text editor and, smaller, on the cards. Red when the value isn't available. */
export function valuePillClass(known: boolean): string {
  return cn("mx-px rounded px-1 align-baseline", known ? "bg-foreground/15 text-foreground" : "bg-red-500/15 text-red-700 dark:text-red-400");
}

/** A template read-only, each {{ value }} as a pill with its label. */
export function ValueText({ text, labels }: { text: string; labels: Map<string, string> }) {
  return <SegmentText segments={parseTemplate(text)} labels={labels} />;
}

/** The same for text that is already in pieces. */
export function SegmentText({ segments, labels }: { segments: readonly TemplateSegment[]; labels: Map<string, string> }) {
  return segments.map((segment, index) => {
    if (segment.type === "text") return segment.text;
    const label = labels.get(segment.path);
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and redrawn whole.
      <span key={index} className={valuePillClass(label !== undefined)}>
        {label ?? "unknown value"}
      </span>
    );
  });
}
