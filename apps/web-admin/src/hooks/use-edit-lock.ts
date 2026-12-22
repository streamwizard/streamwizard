"use client";

import { useState } from "react";
import { editLock, type PostStanding, type ReadOnlyReason } from "@repo/cms/edit-lock";

/**
 * Whether an open post can be edited. The page knows it when it renders, and
 * the server says it when it refuses a save: `onLocked` takes that answer.
 */
export function useEditLock({ inTrash, newer }: Omit<PostStanding, "conflict">) {
  const [answer, onLocked] = useState<ReadOnlyReason | null>(null);
  // An editor that opened on text it can't fully read never held the rest of it, so only a reload ends this.
  const [unreadable, setUnreadable] = useState(newer);
  if (newer && !unreadable) setUnreadable(true);

  const standing = { inTrash: inTrash || answer === "trash", newer: newer || unreadable || answer === "newer" };
  return {
    readOnly: editLock({ ...standing, conflict: false })?.readOnly ?? false,
    /** What to show about it, together with a conflict. */
    lockWith: (conflict: boolean) => editLock({ ...standing, conflict }),
    onLocked,
  };
}
