import { useEffect, useState } from "react";
import type { DataResult } from "@/lib/actions/action-error";

const SEARCH_DELAY_MS = 250;
const MIN_LENGTH = 2;

/**
 * What the server finds for the text in the command menu, a moment after the
 * last keystroke. `search` has to be the same function on every render. Only
 * the answer to the newest text counts, and until it is there the last results
 * stay.
 */
export function usePaletteSearch<T>(term: string, search: (term: string) => Promise<DataResult<T[]>>) {
  const [answer, setAnswer] = useState<{ term: string; results: T[]; failed: boolean }>({
    term: "",
    results: [],
    failed: false,
  });
  const tooShort = term.length < MIN_LENGTH;

  useEffect(() => {
    let stale = false;
    const settle = (results: T[], failed: boolean) => {
      if (!stale) setAnswer({ term, results, failed });
    };
    // Short terms clear the list through the same timer, so results never outlive their query.
    const timer = window.setTimeout(
      () => {
        if (tooShort) return settle([], false);
        search(term)
          .then((found) => settle(found.data ?? [], !!found.error))
          // The request itself failed: offline, a restart or a new version.
          .catch(() => settle([], true));
      },
      tooShort ? 0 : SEARCH_DELAY_MS,
    );
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [term, tooShort, search]);

  return { results: answer.results, failed: answer.failed, searching: !tooShort && answer.term !== term };
}
