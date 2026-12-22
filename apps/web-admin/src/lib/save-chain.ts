// The order of an editor's saves. Every save of one draft goes through one
// chain, so two of them are never on their way at the same time: they could
// arrive in the wrong order, and an action like publishing needs the lock
// version the last one left. Pure, like the timers around it (autosave.ts).

/**
 * How a save ended. "retry": no answer, or a failure that can pass, so the same
 * text is worth sending again. False: the server said no, and nothing was saved.
 * "again": nothing was saved either, and `change` was called with another text
 * that has to be sent instead, right away.
 */
export type SaveOutcome = boolean | "retry" | "again";

/** `unsaved` is false when the server already has this text, for a version of an unchanged post. */
export type SaveDraft<T> = (value: T, unsaved: boolean) => Promise<SaveOutcome>;

export interface SaveChain<T> {
  /** The newest text. Every save reads it when it starts, never earlier. */
  change: (value: T) => void;
  /**
   * Text the server doesn't have yet, or may not have: a save that is still on
   * its way, or whose answer never came.
   */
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
  /** What the server has. Null after a save without an answer: it may have that text now, or not. */
  let saved: string | null = JSON.stringify(initial);
  /** The text of the save that is running. */
  let onItsWay: string | null = null;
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
    const unsaved = hasUnsaved();
    onItsWay = snapshot;
    const outcome = await save(latest, unsaved).catch(() => null);
    onItsWay = null;
    if (outcome === "again") {
      saved = null;
      return attempt(save);
    }
    if (outcome === true) saved = snapshot;
    else if (outcome !== false) saved = null;
    return outcome === true;
  };

  // Text that was taken back while it is on its way counts too: once that save
  // lands, the server has something else than what is on screen.
  const hasUnsaved = () => JSON.stringify(latest) !== saved || (onItsWay !== null && onItsWay !== saved);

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
