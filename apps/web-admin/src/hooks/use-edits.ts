"use client";

import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { useTyped } from "@/providers/post-presence";

/**
 * The setter for everything a person changes. While `readOnly` it does nothing,
 * also for a button that was drawn before that, like Undo in a message. It is
 * the same function on every render. It also tells the other admins who have
 * the post open that someone is writing in it.
 */
export function useEdits<T>(set: Dispatch<SetStateAction<T>>, readOnly: boolean): Dispatch<SetStateAction<T>> {
  const typed = useTyped();
  const closed = useRef(readOnly);
  useLayoutEffect(() => {
    closed.current = readOnly;
  }, [readOnly]);
  return useCallback(
    (next) => {
      if (closed.current) return;
      set(next);
      typed();
    },
    [set, typed],
  );
}
