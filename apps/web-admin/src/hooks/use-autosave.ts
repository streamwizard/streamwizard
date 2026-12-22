"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createSaveChain, type SaveDraft } from "@/lib/save-chain";

export type AutosaveStatus = "idle" | "saving" | "saved" | "error";

/**
 * Saves `value` a moment after it stops changing. Saves never overlap: a
 * change made while one is in flight is saved right after it, so the last
 * write is always the newest value. `save` resolves to whether it worked.
 */
export function useAutosave<T>(value: T, save: SaveDraft<T>, delayMs = 800) {
  const [status, setStatus] = useState<AutosaveStatus>("idle");
  const [chain] = useState(() => createSaveChain(value));
  const saveRef = useRef(save);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    saveRef.current = save;
    chain.change(value);
  });

  /** One autosave through the chain, with the status that goes with it. */
  const autosave = useCallback((latest: T) => {
    setStatus("saving");
    return saveRef.current(latest);
  }, []);
  const settled = useCallback((ok: boolean) => {
    setStatus((current) => (!ok ? "error" : current === "idle" ? "idle" : "saved"));
  }, []);
  const stopTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  /** Saves now if anything is unsaved. Resolves to false when the save failed. */
  const flush = useCallback(async (): Promise<boolean> => {
    stopTimer();
    const ok = await chain.flush(autosave);
    settled(ok);
    return ok;
  }, [chain, autosave, settled, stopTimer]);

  /**
   * Saves what is unsaved, then runs `job` before the next autosave can start.
   * Null when the save failed, and then `job` didn't run.
   */
  const flushThen = useCallback(
    <R>(job: () => Promise<R>): Promise<R | null> => {
      stopTimer();
      let saved = false;
      return chain
        .flushThen(autosave, () => {
          saved = true;
          settled(true);
          return job();
        })
        .finally(() => {
          if (!saved) settled(false);
        });
    },
    [chain, autosave, settled, stopTimer],
  );

  /**
   * Saves the newest value through `saveWith`, changed or not, in turn with
   * the autosaves. Null when the previous one is still running.
   */
  const saveNow = useCallback(
    (saveWith: SaveDraft<T>): Promise<boolean> | null => {
      const saving = chain.force((latest) => {
        setStatus("saving");
        return saveWith(latest);
      });
      return (
        saving?.then((ok) => {
          // Something typed meanwhile has its own save coming, which reports for itself.
          if (!ok || !chain.hasUnsaved()) setStatus(ok ? "saved" : "error");
          return ok;
        }) ?? null
      );
    },
    [chain],
  );

  const serialized = JSON.stringify(value);
  const seen = useRef(serialized);
  useEffect(() => {
    if (serialized === seen.current) return;
    seen.current = serialized;
    // "Saving…" shows while the debounce runs, not only once the request starts.
    setStatus("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), delayMs);
  }, [serialized, delayMs, flush]);

  // Closing the tab mid-edit would lose the last few keystrokes.
  useEffect(() => {
    if (status !== "saving" && status !== "error") return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [status]);

  // Leaving the page inside the debounce still saves what was typed.
  useEffect(
    () => () => {
      if (timer.current) void flush();
    },
    [flush],
  );

  return { status, flush, flushThen, saveNow, hasUnsaved: chain.hasUnsaved };
}
