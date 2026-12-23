"use client";

import type { SectionChange } from "@/lib/cms/revisions/compare-content";
import { END } from "@/lib/cms/revisions/live-marks";
import { MarkButton } from "./mark-button";
import { useMarks } from "./live-marks";

function removedWords(removed: SectionChange[]): string {
  const [first] = removed;
  return removed.length === 1 ? `Removed section: ${first!.title.trim() || "Untitled section"}` : `Removed here: ${removed.length} sections`;
}

/**
 * What happened to a guide section as a whole, below its grip, and which ones
 * were above it. `of`: its id, or END, which has no grip to its left.
 */
export function SectionMarks({ of, folded = false }: { of: string; folded?: boolean }) {
  const context = useMarks();
  const marks = context?.sections.get(of);
  if (!context || !marks) return null;
  const { change, removed } = marks;
  const text = folded && change?.kind === "changed" && change.body.changed ? ["Changed text"] : [];
  const words = [...marks.words, ...text].join(" · ");
  return (
    <>
      {removed.length > 0 && (
        <MarkButton
          kind="removed"
          words={removedWords(removed)}
          className={of === END ? "-top-[18px] left-2" : "-top-[34px] -left-8"}
          onClick={(event) => context.show(event.currentTarget, { words: removedWords(removed), sections: removed })}
        />
      )}
      {change && words && (
        <MarkButton
          kind={change.kind}
          words={words}
          className="top-10 -left-8"
          onClick={(event) => context.show(event.currentTarget, { words, sections: [change] })}
        />
      )}
    </>
  );
}
