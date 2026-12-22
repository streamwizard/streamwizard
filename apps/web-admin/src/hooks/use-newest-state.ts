"use client";

import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";

/**
 * `useState`, and a function that returns the newest value, also before React
 * has rendered it. For code that answers a request while someone is typing.
 */
export function useNewestState<T>(initial: T): [T, Dispatch<SetStateAction<T>>, () => T] {
  const [value, setValue] = useState(initial);
  const newest = useRef(value);
  const change = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    newest.current = typeof next === "function" ? (next as (current: T) => T)(newest.current) : next;
    setValue(newest.current);
  }, []);
  const read = useCallback(() => newest.current, []);
  return [value, change, read];
}
