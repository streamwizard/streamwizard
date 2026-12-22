import { createSaveChain, type SaveDraft } from "@/lib/save-chain";

// When an open editor saves: after a pause in typing, again by itself when a
// save got no answer, and once more when the editor closes. The order of the
// saves is up to the chain. Pure: the hook (use-autosave) adds React.

export type AutosaveStatus = "idle" | "saving" | "saved" | "error" | "retrying";

/** The wait before each next try of a save that got no answer. The last one repeats. */
export const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000];

/** While someone types on without a pause, their text is still put in the browser this often. */
export const PARK_EVERY_MS = 1_000;

const PAUSE_MS = 800;

export interface AutosaveTimers {
  set: (run: () => void, ms: number) => unknown;
  clear: (timer: unknown) => void;
}

export interface AutosaveHandlers<T> {
  save: SaveDraft<T>;
  /** Keeps the text in this browser, or lets the copy go when the server has all of it. */
  park?: (value: T, unsaved: boolean) => void;
}

export interface AutosaveOptions<T> extends AutosaveHandlers<T> {
  initial: T;
  onStatus: (status: AutosaveStatus) => void;
  timers?: AutosaveTimers;
}

export interface Autosave<T> {
  /** From now on these. A component has new ones after every render. */
  update: (handlers: AutosaveHandlers<T>) => void;
  /** The text on screen. The same value as last time changes nothing. */
  change: (value: T) => void;
  hasUnsaved: () => boolean;
  /** Saves now if anything is unsaved. Resolves to false when the save failed. */
  flush: () => Promise<boolean>;
  /**
   * Saves what is unsaved, then runs `job` before the next save can start.
   * Null when the save failed, and then `job` didn't run.
   */
  flushThen: <R>(job: () => Promise<R>) => Promise<R | null>;
  /**
   * Saves the newest text through `save`, changed or not, in turn with the
   * autosaves. Null when the previous one is still running.
   */
  saveNow: (save: SaveDraft<T>) => Promise<boolean> | null;
  /** Puts the text as it is now in the browser. For a page that may not come back. */
  park: () => void;
  /** The editor is open. Returns what to run when it closes: a last save, with the text parked until it lands. */
  open: () => () => void;
}

type Timer = "pause" | "retry" | "park";

const BROWSER_TIMERS: AutosaveTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export function createAutosave<T>(options: AutosaveOptions<T>): Autosave<T> {
  const { initial, onStatus, timers = BROWSER_TIMERS } = options;
  let handlers: AutosaveHandlers<T> = options;
  const chain = createSaveChain(initial);
  const running = new Map<Timer, unknown>();
  let latest = initial;
  let status: AutosaveStatus = "idle";
  let closed = false;
  /** Saves in a row that got no answer. */
  let unanswered = 0;

  const stop = (name: Timer) => {
    if (running.has(name)) timers.clear(running.get(name));
    running.delete(name);
  };
  const start = (name: Timer, run: () => void, ms: number) => {
    stop(name);
    const timer = timers.set(() => {
      running.delete(name);
      run();
    }, ms);
    running.set(name, timer);
  };
  const show = (next: AutosaveStatus) => {
    status = next;
    onStatus(next);
  };
  const park = () => {
    stop("park");
    handlers.park?.(latest, chain.hasUnsaved());
  };

  /** One save, with the status and the next try that go with how it ended. */
  const tracked =
    (send: SaveDraft<T>): SaveDraft<T> =>
    async (value, unsaved) => {
      stop("retry");
      show("saving");
      try {
        const outcome = await send(value, unsaved);
        if (outcome !== "again") show(outcome === true ? "saved" : outcome === "retry" ? "retrying" : "error");
        if (outcome !== "retry") unanswered = 0;
        else if (!closed) start("retry", () => void flush(), RETRY_DELAYS_MS[unanswered++] ?? RETRY_DELAYS_MS.at(-1)!);
        return outcome;
      } catch (error) {
        show("error");
        throw error;
      }
    };
  const autosave = tracked((value, unsaved) => handlers.save(value, unsaved));

  /** Nothing is unsaved, also when that is because the typing was taken back. */
  const settle = () => {
    if (status !== "idle") show("saved");
  };

  const flush = async (): Promise<boolean> => {
    stop("pause");
    const ok = await chain.flush(autosave);
    if (ok) settle();
    return ok;
  };

  return {
    update: (next) => {
      handlers = next;
    },
    change: (value) => {
      if (value === latest) return;
      latest = value;
      chain.change(value);
      // "Saving…" shows during the pause too, not only once the request starts.
      show("saving");
      start("pause", () => void flush(), PAUSE_MS);
      if (handlers.park && !running.has("park")) start("park", park, PARK_EVERY_MS);
    },
    hasUnsaved: chain.hasUnsaved,
    flush,
    flushThen: (job) => {
      stop("pause");
      return chain.flushThen(autosave, () => {
        settle();
        return job();
      });
    },
    saveNow: (send) =>
      chain.force(tracked(send))?.then((ok) => {
        if (!ok) return false;
        // Text typed meanwhile has its own save coming, which reports for itself.
        if (chain.hasUnsaved()) show("saving");
        // The copy may have held that text, and went when the older one landed.
        park();
        return true;
      }) ?? null,
    park,
    open: () => {
      closed = false;
      return () => {
        closed = true;
        stop("retry");
        stop("pause");
        park();
        if (chain.hasUnsaved()) void flush();
      };
    },
  };
}
