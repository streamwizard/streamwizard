"use client";

import { useRef, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import type { PickerOption } from "@/components/content/editor/chip-picker";
import type { ContentDraft } from "@/lib/cms/draft";
import { leftOutMessages, withoutLeftOut, withoutMergedTags, type LeftOut, type LeftOutNames } from "@/lib/cms/editor/left-out";

/** After a save: takes what it left out off the open draft, puts a merged tag's new one in, and tells the admin. */
export function useLeftOut(
  setDraft: Dispatch<SetStateAction<ContentDraft>>,
  setTagOptions: Dispatch<SetStateAction<PickerOption[]>>,
  names: LeftOutNames,
) {
  const told = useRef(new Set<string>());
  return (saved: ContentDraft, leftOut: LeftOut) => {
    setDraft((current) => withoutLeftOut(current, leftOut));
    setTagOptions((current) => withoutMergedTags(current, leftOut.mergedTags));
    for (const message of leftOutMessages(saved, leftOut, names, told.current)) toast.warning(message);
  };
}
