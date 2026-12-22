"use client";

import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from "react";

/**
 * The setter for everything a person changes. While `readOnly` it does nothing,
 * also for a button that was drawn before that, like Undo in a message. It is
 * the same function on every render.
 */
export function useEdits<T>(set: Dispatch<SetStateAction<T>>, readOnly: boolean): Dispatch<SetStateAction<T>> {
  const closed = useRef(readOnly);
  useLayoutEffect(() => {
    closed.current = readOnly;
  }, [readOnly]);
  return useCallback(
    (next) => {
      if (!closed.current) set(next);
    },
    [set],
  );
}
