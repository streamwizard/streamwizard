"use client";

import { useCallback, useEffect, useState } from "react";
import { requestOrFail } from "@/lib/actions/guard-request";

type Loaded<T> = { status: "loading" } | { status: "failed"; error: string } | { status: "ready"; data: T };

/** Loads something when a window opens. `load` has to stay the same function while its answer should be kept. */
export function useLoad<T>(load: () => Promise<{ data: T; error: null } | { data: null; error: string }>): Loaded<T> & { retry(): void } {
  const [state, setState] = useState<Loaded<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    void requestOrFail(load, (error) => ({ data: null, error }), "Couldn't load this. Check your connection and try again.").then((result) => {
      if (!live) return;
      setState(result.error === null ? { status: "ready", data: result.data } : { status: "failed", error: result.error });
    });
    return () => {
      live = false;
    };
    // `attempt` is only a reason to load again.
  }, [load, attempt]);

  return { ...state, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}
