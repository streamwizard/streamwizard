import { useEffect, useMemo, useState } from "react";
import { createLiveComparison, NO_MARKS, type LiveMarks, type LiveText } from "@/lib/cms/revisions/live-marks";

/** How long nobody typed. The marks of what stayed move along until then. */
const PAUSE_MS = 500;
/** About half a frame. Opening a long guide compares every section, and a key press can come in between. */
const WORK_MS = 8;

/** What differs from the live text, a moment after the typing stops. Nothing without a live text. */
export function useLiveMarks({ body, sections }: LiveText, live: LiveText | null): LiveMarks {
  const comparison = useMemo(() => live && createLiveComparison(live), [live]);
  const [made, setMade] = useState({ comparison, marks: NO_MARKS });

  useEffect(() => {
    if (!comparison) return;
    const draft = { body, sections };
    const steps = comparison.steps(draft);
    const work = () => {
      const started = performance.now();
      while (steps.length > 0) {
        steps.shift()!();
        if (performance.now() - started > WORK_MS) return void (timer = setTimeout(work));
      }
      setMade({ comparison, marks: comparison.all(draft) });
    };
    let timer = setTimeout(work, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [comparison, body, sections]);

  // Another live text: it was published or taken off the site, and none of the marks is about that.
  return made.comparison === comparison ? made.marks : NO_MARKS;
}
