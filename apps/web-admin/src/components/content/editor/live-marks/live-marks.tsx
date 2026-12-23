"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@repo/ui";
import { BlockList } from "@/components/content/revisions/block-list";
import { ContentChanges } from "@/components/content/revisions/content-changes";
import { useLiveMarks } from "@/hooks/use-live-marks";
import { imageAddresses } from "@/lib/cms/media/doc-images";
import type { BlockMark, LiveMarks as Marks, LiveText } from "@/lib/cms/revisions/live-marks";
import type { SectionChange } from "@/lib/cms/revisions/compare-content";

/** What a mark opens: the difference, the way the history shows it. */
type Difference = { words: string } & ({ changes: BlockMark["changes"] } | { sections: SectionChange[] });

interface Context extends Marks {
  /** Opens a difference next to its mark, which gets the focus back afterwards. */
  show: (mark: HTMLElement, difference: Difference) => void;
}

const LiveMarksContext = createContext<Context | null>(null);

/** Null when nothing is compared with the site. */
export function useMarks(): Context | null {
  return useContext(LiveMarksContext);
}

function DifferenceView({ difference, texts }: { difference: Difference; texts: LiveText[] }) {
  // The comparison only has their ids.
  const [images] = useState(() =>
    imageAddresses(texts.flatMap(({ body, sections }) => [body, ...sections.map((section) => section.body)])),
  );
  if ("sections" in difference)
    return (
      <ContentChanges diff={{ fields: [], body: null, sections: difference.sections, other: [], changed: true }} guide names={{}} images={images} />
    );
  const { changes } = difference;
  return (
    <div className="-mx-3 text-sm leading-6">
      <BlockList diff={{ changes, changed: true, unexplained: changes.length === 0 }} images={images} />
    </div>
  );
}

interface LiveMarksProps {
  /** Null: nothing to compare with. */
  live: LiveText | null;
  /** The version of `live`. The page gives a new copy of the same text with every refresh. */
  publishedAt: string | null;
  draft: LiveText;
  children: React.ReactNode;
}

/**
 * Compares the draft with what is on the site, for the marks next to the text
 * (text-marks.tsx) and the sections (section-marks.tsx). They are drawn over
 * the text and not in it: nothing of them can end up in a save, a copy or undo.
 */
export function LiveMarks({ live, publishedAt, draft, children }: LiveMarksProps) {
  const [against, setAgainst] = useState({ live, publishedAt });
  if (against.publishedAt !== publishedAt || (against.live === null) !== (live === null)) setAgainst({ live, publishedAt });
  const marks = useLiveMarks(draft, against.live);

  const [shown, setShown] = useState<Difference | null>(null);
  const [open, setOpen] = useState(false);
  const mark = useRef<HTMLElement | null>(null);
  const show = useCallback((element: HTMLElement, difference: Difference) => {
    mark.current = element;
    setShown(difference);
    setOpen(true);
  }, []);
  const context = useMemo(() => against.live && { ...marks, show }, [against.live, marks, show]);

  return (
    <LiveMarksContext.Provider value={context}>
      {children}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor virtualRef={mark as React.RefObject<HTMLElement>} />
        {shown && (
          <PopoverContent
            align={"sections" in shown ? "start" : "end"}
            aria-label={shown.words}
            className="max-h-[min(24rem,var(--radix-popover-content-available-height))] w-[30rem] max-w-[calc(100vw-2rem)] space-y-2 overflow-y-auto p-3"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              mark.current?.focus({ preventScroll: true });
            }}
          >
            <p className="text-sm font-medium">{shown.words}</p>
            <DifferenceView difference={shown} texts={[against.live ?? draft, draft]} />
          </PopoverContent>
        )}
      </Popover>
    </LiveMarksContext.Provider>
  );
}
