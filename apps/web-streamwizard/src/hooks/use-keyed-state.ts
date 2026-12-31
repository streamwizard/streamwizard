import { useState } from "react";

/**
 * State that starts over from `start()` each time `key` changes, for something
 * the user can change that has to follow a prop. The reset happens while
 * rendering, so the old value never shows for the new key.
 */
export function useKeyedState<T>(key: unknown, start: () => T) {
  const [value, setValue] = useState(start);
  const [startedFor, setStartedFor] = useState(key);
  if (!Object.is(startedFor, key)) {
    setStartedFor(() => key);
    setValue(start);
  }
  return [value, setValue] as const;
}
