"use client";

import { useEffect } from "react";
import { leavesPage } from "@/lib/cms/preview-page";

// Links in a draft preview open in a new tab. The admin shows this page in a
// frame next to the editor, and no other page of the site (or anyone else's)
// may load in there: following a link would leave a blank pane. Jumps to a
// heading stay. In that frame a plain click on a link in the text goes to the
// editor instead (lib/cms/preview-places.ts).

export function PreviewLinks() {
  useEffect(() => {
    // On the way down, so next/link already finds the target and leaves the click to the browser.
    const openInNewTab = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!link?.href || !leavesPage(link, window.location)) return;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    };
    document.addEventListener("click", openInNewTab, true);
    return () => document.removeEventListener("click", openInNewTab, true);
  }, []);

  return null;
}
