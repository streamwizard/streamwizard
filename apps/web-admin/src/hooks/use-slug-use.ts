"use client";

import { useEffect, useState } from "react";
import { isValidSlug } from "@repo/cms";
import { checkSlugAction } from "@/actions/cms/slug";
import type { ContentType } from "@/lib/cms/draft";
import type { SlugUse } from "@/lib/cms/publish/slug-use";

const DEBOUNCE_MS = 400;

/**
 * Who else has this slug, looked up a moment after it stops changing. Null
 * while that is unknown, also when the lookup fails: publishing checks again.
 */
export function useSlugUse(contentId: string, type: ContentType, rawSlug: string): SlugUse | null {
  const slug = rawSlug.trim();
  const [checked, setChecked] = useState<{ slug: string; use: SlugUse | null } | null>(null);

  useEffect(() => {
    if (!isValidSlug(slug)) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const result = await checkSlugAction(contentId, type, slug).catch(() => null);
      if (!stale) setChecked({ slug, use: result?.use ?? null });
    }, DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [contentId, type, slug]);

  return checked?.slug === slug ? checked.use : null;
}
