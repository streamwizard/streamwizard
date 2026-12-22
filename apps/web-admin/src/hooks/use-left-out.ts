"use client";

import { useRef, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import type { ContentDraft } from "@/lib/cms/draft";
import { leftOutMessages, withoutLeftOut, type LeftOut, type LeftOutNames } from "@/lib/cms/editor/left-out";

/** After a save: takes what it left out off the open draft, and tells the admin. */
export function useLeftOut(setDraft: Dispatch<SetStateAction<ContentDraft>>, names: LeftOutNames) {
  const told = useRef(new Set<string>());
  return (saved: ContentDraft, leftOut: LeftOut) => {
    setDraft((current) => withoutLeftOut(current, leftOut));
    for (const message of leftOutMessages(saved, leftOut, names, told.current)) toast.warning(message);
  };
}
