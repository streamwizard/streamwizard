"use client";

import { useEffect, useState } from "react";
import { createAutosave, type Autosave, type AutosaveStatus } from "@/lib/autosave";
import type { SaveDraft } from "@/lib/save-chain";

export type { AutosaveStatus };

/**
 * Saves `value` a moment after it stops changing. Saves never overlap: a
 * change made while one is in flight is saved right after it, so the last
 * write is always the newest value. `save` resolves to whether it worked, or
 * to "retry" to be called again later. With `park` the text is also kept in
 * the browser until it is saved.
 */
export function useAutosave<T>(
  value: T,
  save: SaveDraft<T>,
  park?: (value: T, unsaved: boolean) => void,
): Pick<Autosave<T>, "flush" | "flushThen" | "saveNow" | "hasUnsaved" | "park"> & { status: AutosaveStatus } {
  const [status, setStatus] = useState<AutosaveStatus>("idle");
  const [autosave] = useState(() => createAutosave<T>({ initial: value, save, park, onStatus: setStatus }));
  useEffect(() => {
    autosave.update({ save, park });
    autosave.change(value);
  });

  // Closing the tab mid-edit would lose the last few keystrokes.
  const waiting = status === "saving" || status === "error" || status === "retrying";
  useEffect(() => {
    if (!waiting) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [waiting]);

  // Leaving the page still saves what was typed.
  useEffect(() => autosave.open(), [autosave]);

  const { flush, flushThen, saveNow, hasUnsaved, park: parkNow } = autosave;
  return { status, flush, flushThen, saveNow, hasUnsaved, park: parkNow };
}
