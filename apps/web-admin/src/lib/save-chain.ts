// The order of an editor's saves. Every save of one draft goes through one
// chain, so two of them are never on their way at the same time: the second
// would carry the lock version the first one just used up, and be refused as
// if someone else had saved. Pure: the hook (use-autosave) adds React and the
// timer.

export type SaveDraft<T> = (value: T) => Promise<boolean>;

export interface SaveChain<T> {
  /** The newest text. Every save reads it when it starts, never earlier. */
  change: (value: T) => void;
  /** Text the server doesn't have yet, a save that is still on its way included. */
  hasUnsaved: () => boolean;
  /** Saves until nothing is unsaved. Resolves to false when a save failed. */
  flush: (save: SaveDraft<T>) => Promise<boolean>;
  /**
   * Flushes, then runs `job` before any later save can start. For an action
   * that carries the lock version the last save left. Null when the save failed,
   * and then `job` doesn't run.
   */
  flushThen: <R>(save: SaveDraft<T>, job: () => Promise<R>) => Promise<R | null>;
  /**
   * Saves the newest text once, changed or not. Null when another forced save
   * is still waiting or running: that one already covers the request.
   */
  force: (save: SaveDraft<T>) => Promise<boolean> | null;
}

export function createSaveChain<T>(initial: T): SaveChain<T> {
  let latest = initial;
  let saved = JSON.stringify(initial);
  let tail: Promise<unknown> = Promise.resolve();
  let forcing = false;

  const enqueue = <R>(job: () => Promise<R>): Promise<R> => {
    const run = tail.then(job);
    // Whoever asked gets the error. The next in line still has its turn.
    tail = run.catch(() => undefined);
    return run;
  };

  /** One save of the text as it is now. A save that throws counts as failed, so the chain never breaks. */
  const attempt = async (save: SaveDraft<T>): Promise<boolean> => {
    const snapshot = JSON.stringify(latest);
    const ok = await save(latest).catch(() => false);
    if (ok) saved = snapshot;
    return ok;
  };

  const hasUnsaved = () => JSON.stringify(latest) !== saved;

  const saveAll = async (save: SaveDraft<T>): Promise<boolean> => {
    // Loops when something changed while a save was on its way.
    while (hasUnsaved()) {
      if (!(await attempt(save))) return false;
    }
    return true;
  };

  return {
    change: (value) => {
      latest = value;
    },
    hasUnsaved,
    flush: (save) => enqueue(() => saveAll(save)),
    flushThen: (save, job) => enqueue(async () => ((await saveAll(save)) ? job() : null)),
    force: (save) => {
      if (forcing) return null;
      forcing = true;
      return enqueue(() => attempt(save)).finally(() => {
        forcing = false;
      });
    },
  };
}
