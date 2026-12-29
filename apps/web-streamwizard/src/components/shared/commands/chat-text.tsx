"use client";

import { useCallback, useMemo } from "react";
import { TextWithValues } from "@/components/shared/fields/text-with-values";
import { rankValues } from "@/components/shared/fields/value-mention";
import type { OfferedValue } from "@/lib/commands/describe";

type ChatTextProps = {
  id: string;
  value: string;
  placeholder: string;
  /** Its name for a screen reader, when no label with the id `<id>-label` is next to it. */
  label?: string;
  offered: readonly OfferedValue[];
  onChange(value: string): void;
};

/** A text the bot says, with the values it can have there. */
export function ChatText({ offered, ...props }: ChatTextProps) {
  const labels = useMemo(() => new Map(offered.map(({ path, label }) => [path, label])), [offered]);
  const matchesFor = useCallback(
    (query: string) => {
      const best = rankValues(offered, query);
      // Grouped, with the group of the best match first.
      const sources = [...new Set(best.map(({ source }) => source))];
      return sources.flatMap((source) => best.filter((value) => value.source === source).map(({ path, label }) => ({ value: path, label, group: source })));
    },
    [offered],
  );
  return <TextWithValues {...props} labels={labels} matchesFor={matchesFor} />;
}
