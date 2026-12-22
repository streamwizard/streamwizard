"use client";

import { useDeferredValue, useMemo } from "react";
import { countWords } from "@repo/cms";
import { useLinkCheck } from "@/hooks/use-link-check";
import { useSameValue } from "@/hooks/use-same-value";
import { deriveDraft, type ContentDraft, type ContentType } from "@/lib/cms/draft";
import { publishReadiness } from "@repo/cms/publish/readiness";
import type { SlugUse } from "@repo/cms/publish/slug-use";

type CoverAndSocialImages = Record<string, { alt: string; decorative: boolean; mimeType: string }>;

export interface DraftOverviewInput {
  type: ContentType;
  draft: ContentDraft;
  images: CoverAndSocialImages;
  slugUse: SlugUse | null;
  /** The publish or schedule dialog is open. */
  publishing: boolean;
}

/**
 * What the editor shows about the text: outline, counts and publish checks.
 * Worked out right after a key press instead of before it shows, so it can be
 * a moment behind the draft. Not while `publishing`: whether the post is ready
 * is decided on the draft itself, like saving is.
 */
export function useDraftOverview({ type, draft, images, slugUse, publishing }: DraftOverviewInput) {
  const deferred = useDeferredValue(draft);
  const shown = publishing ? draft : deferred;
  const derived = useMemo(() => deriveDraft(type, shown), [type, shown]);
  const links = useLinkCheck(type, shown);
  const readiness = useMemo(() => {
    const cover = shown.coverAssetId ? images[shown.coverAssetId] : undefined;
    const og = shown.ogAssetId ? images[shown.ogAssetId] : undefined;
    return publishReadiness(type, shown, {
      coverAlt: cover && { alt: cover.alt, decorative: cover.decorative },
      socialImageType: og?.mimeType,
      slugUse,
      links,
    });
  }, [type, shown, images, slugUse, links]);
  const sectionWords = useMemo(
    () => (derived.sections ?? []).map((section) => countWords(section.body_text)),
    [derived.sections],
  );

  return {
    toc: useSameValue(derived.toc),
    readiness: useSameValue(readiness),
    sectionWords: useSameValue(sectionWords),
    words: derived.words,
    minutes: derived.minutes,
  };
}
