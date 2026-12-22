import type { CmsMediaItem } from "@/lib/cms/media/media-items";

// Several uploads next to each other, without the screen: which file goes next,
// what one that fails or is stopped means for the rest (nothing), and files
// that are the same as another one.

export type UploadState =
  /** For its turn, or for the same file in another row. */
  | { step: "waiting" }
  | { step: "checking" }
  /** At 100 the file is there, and the server looks at it. */
  | { step: "uploading"; percent: number }
  | { step: "done"; image: CmsMediaItem }
  | { step: "failed"; error: string }
  | { step: "stopped" }
  /** In the library already: up to them. */
  | { step: "known"; image: CmsMediaItem }
  /** They took the one in the library. */
  | { step: "kept"; image: CmsMediaItem };

export interface UploadRow {
  id: number;
  file: File;
  state: UploadState;
}

export interface UploadQueueSteps {
  /** Null when it can't be worked out: then the file isn't looked up. */
  fingerprint: (file: File) => Promise<string | null>;
  /** The image in the library that was made from the same file. */
  find: (fingerprint: string, signal: AbortSignal) => Promise<CmsMediaItem | null>;
  /** Null when `signal` stopped it. */
  upload: (
    file: File,
    options: { signal: AbortSignal; onProgress: (percent: number) => void },
  ) => Promise<{ error: string | null; asset: CmsMediaItem | null } | null>;
  /** Says why a step didn't get through. */
  explain: (error: unknown) => string;
  atOnce?: number;
}

interface Job extends UploadRow {
  fingerprint: string | null;
  /** They know it is in the library, and want it again. */
  again: boolean;
  running: AbortController | null;
}

const FAILED = "Couldn't upload the image. Try again?";

/** Still going, or about to. */
export const isBusy = ({ state }: UploadRow) =>
  state.step === "waiting" || state.step === "checking" || state.step === "uploading";

/** Not any more once the file is sent: it is as good as in. */
export const canStop = (row: UploadRow) => isBusy(row) && !(row.state.step === "uploading" && row.state.percent === 100);

export type UploadQueue = ReturnType<typeof createUploadQueue>;

export function createUploadQueue({ fingerprint, find, upload, explain, atOnce = 3 }: UploadQueueSteps) {
  const jobs: Job[] = [];
  let rows: UploadRow[] = [];
  const listeners = new Set<() => void>();

  const set = (job: Job, state: UploadState) => {
    job.state = state;
    rows = jobs.map(({ id, file, state }) => ({ id, file, state }));
    for (const listener of listeners) listener();
  };

  /** Whether the same file is on its way in another row. Once it is in, this one is looked up again. */
  const hasTwin = (job: Job) =>
    !job.again &&
    job.fingerprint !== null &&
    jobs.some((other) => other !== job && other.running && other.fingerprint === job.fingerprint);

  const work = async (job: Job, signal: AbortSignal): Promise<UploadState> => {
    if (!job.again) {
      job.fingerprint ??= await fingerprint(job.file);
      if (hasTwin(job)) return { step: "waiting" };
      const image = job.fingerprint && (await find(job.fingerprint, signal));
      if (image) return { step: "known", image };
    }
    if (signal.aborted) return { step: "stopped" };
    const onProgress = (percent: number) => {
      if (!signal.aborted) set(job, { step: "uploading", percent });
    };
    onProgress(0);
    const result = await upload(job.file, { signal, onProgress });
    return result?.asset ? { step: "done", image: result.asset } : { step: "failed", error: result?.error ?? FAILED };
  };

  const run = async (job: Job) => {
    const { signal } = (job.running = new AbortController());
    set(job, { step: "checking" });
    const state = await work(job, signal).catch((error): UploadState => ({ step: "failed", error: explain(error) }));
    // Stopped meanwhile, and maybe started again: this run has no say any more.
    if (signal.aborted) return;
    job.running = null;
    set(job, state);
    next();
  };

  const next = () => {
    for (const job of jobs) {
      if (jobs.filter(({ running }) => running).length >= atOnce) return;
      if (job.state.step === "waiting" && !hasTwin(job)) void run(job);
    }
  };

  const change = (id: number, from: UploadState["step"][], update: (job: Job) => UploadState) => {
    const job = jobs.find((one) => one.id === id);
    if (!job || !from.includes(job.state.step)) return;
    set(job, update(job));
    next();
  };

  const stop = (job: Job) => {
    job.running?.abort();
    job.running = null;
    set(job, { step: "stopped" });
  };

  return {
    rows: () => rows,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    add(files: readonly File[]) {
      for (const file of files) {
        const job: Job = { id: jobs.length, file, state: { step: "waiting" }, fingerprint: null, again: false, running: null };
        jobs.push(job);
        set(job, job.state);
      }
      next();
    },
    retry: (id: number) => change(id, ["failed", "stopped"], () => ({ step: "waiting" })),
    uploadAnyway: (id: number) =>
      change(id, ["known"], (job) => {
        job.again = true;
        return { step: "waiting" };
      }),
    keep: (id: number) =>
      change(id, ["known"], ({ state }) => (state.step === "known" ? { step: "kept", image: state.image } : state)),
    stop(id: number) {
      const job = jobs.find((one) => one.id === id);
      if (job && canStop(job)) stop(job);
      next();
    },
    /** Everything that can still be stopped, or with `now` also what is almost in. */
    stopAll({ now = false } = {}) {
      for (const job of jobs) if (canStop(job) || (now && isBusy(job))) stop(job);
    },
  };
}
