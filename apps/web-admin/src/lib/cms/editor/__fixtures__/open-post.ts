import { createAutosave, type Autosave, type AutosaveStatus } from "@/lib/autosave";
import type { ContentDraft } from "@/lib/cms/draft";
import { createLocalCopy } from "@/lib/cms/editor/local-copy";
import { readLocalDrafts } from "@/lib/cms/editor/local-draft";
import { createPostSaves } from "@/lib/cms/editor/post-saves";
import type { SaveDraftResult } from "@/lib/cms/save-draft";
import { draftOf, postServer } from "./post-server";

export const POST = "post-1";

/** What happens to one save: it arrives or not, before or after the editor gave up on it, and is answered or not. */
export type Fate = "arrives" | "answer lost" | "never arrives" | { arrivesLate: number } | { answer: SaveDraftResult };

/** An open editor with a clock, a browser and a server of its own, put together like use-post-saves does. */
export function openPost(latency: () => number = () => 100) {
  const server = postServer();
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  const clock = {
    set: (run: () => void, ms: number) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return timer;
    },
    clear: (timer: unknown) => {
      timers = timers.filter((one) => one !== timer);
    },
  };
  const wait = (ms: number) => new Promise<void>((resolve) => void clock.set(resolve, ms));

  let fate: () => Fate = () => "arrives";
  let status: AutosaveStatus = "idle";
  let text = "";
  let typedAt = 0;
  let onTheirWay = 0;
  const seen = {
    version: server.page().lockVersion,
    conflict: false,
    moved: 0,
    refused: [] as string[],
    sentAt: [] as number[],
    mostAtOnce: 0,
  };

  const post = createPostSaves({
    opened: server.page(),
    copy: createLocalCopy(POST, null),
    send: async (request) => {
      seen.sentAt.push(now);
      seen.mostAtOnce = Math.max(seen.mostAtOnce, ++onTheirWay);
      const how = fate();
      await wait(latency());
      try {
        if (how === "arrives") return server.save(request);
        if (typeof how === "object" && "answer" in how) return how.answer;
        if (how === "answer lost") server.save(request);
        if (typeof how === "object") clock.set(() => server.save(request), how.arrivesLate);
        throw new TypeError("Failed to fetch");
      } finally {
        onTheirWay -= 1;
      }
    },
    onSaved: (_draft, _result, moved) => void (seen.moved += moved ? 1 : 0),
    onVersion: (version) => void (seen.version = version),
    onConflict: () => void (seen.conflict = true),
    onRefused: (message) => void seen.refused.push(message),
  });
  const save = (kind: "autosave" | "manual") => (draft: ContentDraft, unsaved: boolean) =>
    post.save(draft, kind, unsaved).catch(() => "retry" as const);
  const autosave: Autosave<ContentDraft> = createAutosave({
    initial: draftOf(""),
    save: save("autosave"),
    park: post.park,
    onStatus: (next) => void (status = next),
    timers: clock,
  });
  const close = autosave.open();

  /** Lets time pass, with everything that is due in it. */
  const pass = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      await settle();
      const due = timers.reduce<(typeof timers)[number] | null>(
        (first, one) => (one.at <= until && (!first || one.at < first.at) ? one : first),
        null,
      );
      if (!due) break;
      clock.clear(due);
      now = due.at;
      due.run();
    }
    now = until;
  };

  return {
    server,
    seen,
    post,
    pass,
    close,
    type: (next: string) => {
      text = next;
      typedAt = now;
      autosave.change(draftOf(next));
    },
    flush: autosave.flush,
    saveVersion: () => autosave.saveNow(save("manual")),
    publish: () => autosave.flushThen(() => post.move(async (lock) => (await wait(latency()), server.move(lock)))),
    /** What happens to every save from now on. */
    network: (next: Fate | (() => Fate)) => {
      fate = typeof next === "function" ? next : () => next;
    },
    text: () => text,
    typedAgo: () => now - typedAt,
    status: () => status,
    /** What this browser holds, the newest first. */
    parked: () => readLocalDrafts(POST).map(({ stored }) => stored.draft.title),
  };
}

/** Lets every promise that can go on do so first, like a browser does between two events. */
const settle = () => new Promise<void>((resolve) => void setImmediate(resolve));
