"use client";

import { useEffect, useMemo, useState } from "react";
import { checkLinksAction } from "@/actions/cms/links";
import type { ContentDraft, ContentType } from "@/lib/cms/draft";
import { linksToCheck, type LinkCheck } from "@repo/cms/publish/link-check";

const DEBOUNCE_MS = 500;

/**
 * Where the draft's links to our own posts lead, looked up a moment after a
 * link is added or changed, and again on coming back to the tab: the post it
 * pointed at may have been made or published there. Null when the lookup
 * failed. Publishing checks again on the server.
 */
export function useLinkCheck(type: ContentType, draft: ContentDraft): LinkCheck {
  const { body, sections } = draft;
  const key = useMemo(() => JSON.stringify(linksToCheck(type, { body, sections })), [type, body, sections]);
  const [check, setCheck] = useState<LinkCheck>({});

  useEffect(() => {
    const hrefs = JSON.parse(key) as string[];
    if (hrefs.length === 0) return;
    let stale = false;
    const run = async () => {
      const result = await checkLinksAction(hrefs).catch(() => null);
      if (!stale) setCheck(result?.targets ?? null);
    };
    const timer = setTimeout(run, DEBOUNCE_MS);
    window.addEventListener("focus", run);
    return () => {
      stale = true;
      clearTimeout(timer);
      window.removeEventListener("focus", run);
    };
  }, [key]);

  return check;
}
