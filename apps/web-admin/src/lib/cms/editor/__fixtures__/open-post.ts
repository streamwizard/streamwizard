import type { ReadOnlyReason } from "@repo/cms/edit-lock";
import { createAutosave, type Autosave, type AutosaveStatus } from "@/lib/autosave";
import type { ContentDraft } from "@/lib/cms/draft";
import { createLocalCopy } from "@/lib/cms/editor/local-copy";
import { readLocalDrafts } from "@/lib/cms/editor/local-draft";
import { createPostSaves, type Conflict, type Side } from "@/lib/cms/editor/post-saves";
import type { SaveDraftResult } from "@/lib/cms/save-draft";
import type { TheirVersion } from "@/types/cms";
import { draftOf, postServer } from "./post-server";

export const POST = "post-1";

/** What happens to one request: it arrives or not, before or after the editor gave up on it, and is answered or not. */
export type Fate = "arrives" | "answer lost" | "never arrives" | { arrivesLate: number } | { answer: SaveDraftResult };

/** An open editor with a clock, a browser and a server of its own, put together like use-post-saves does. */
export function openPost(latency: () => number = () => 100, opened: ContentDraft = draftOf("")) {
  const server = postServer(opened);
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
  let draft = opened;
  let typedAt = 0;
  let onTheirWay = 0;
  let question: Conflict | null = null;
  const seen = {
    version: server.page().lockVersion,
    /** How often the admin was asked to choose. */
    asked: 0,
    conflict: false,
    /** Every time someone else's save went into the text, with the text from before it. */
    merges: [] as { mine: ContentDraft; theirs: ContentDraft; result: ContentDraft; chose: Side | null }[],
    moved: 0,
    refused: [] as string[],
    /** Every time the post could no longer be edited, or could again. */
    locked: [] as (ReadOnlyReason | null)[],
    notKept: [] as string[],
    sentAt: [] as number[],
    mostAtOnce: 0,
  };

  /** One request, with whatever happens to it on the way. */
  const request = async <R>(run: () => R, answered: (answer: SaveDraftResult) => R): Promise<R> => {
    seen.sentAt.push(now);
    seen.mostAtOnce = Math.max(seen.mostAtOnce, ++onTheirWay);
    const how = fate();
    await wait(latency());
    try {
      if (how === "arrives") return run();
      if (typeof how === "object" && "answer" in how) return answered(how.answer);
      if (how === "answer lost") run();
      if (typeof how === "object") clock.set(run, how.arrivesLate);
      throw new TypeError("Failed to fetch");
    } finally {
      onTheirWay -= 1;
    }
  };
  const show = (next: ContentDraft) => {
    draft = next;
    autosave.change(next);
  };

  const post = createPostSaves({
    type: "guide",
    draft: opened,
    opened: server.page(),
    copy: createLocalCopy(POST, null),
    newest: () => draft,
    send: (sent) => request(() => server.save(sent), (answer) => answer),
    keepBoth: (sent) =>
      request<{ error: string | null; theirs: TheirVersion | null; locked?: ReadOnlyReason }>(
        () => server.keepBoth(sent),
        ({ error }) => ({ error, theirs: null }),
      ),
    onSaved: (_draft, _result, moved) => void (seen.moved += moved ? 1 : 0),
    onVersion: (version) => void (seen.version = version),
    onMerged: (next, theirs, chose) => {
      seen.merges.push({ mine: draft, theirs: theirs.draft, result: next, chose });
      question = null;
      seen.conflict = false;
      show(next);
    },
    onConflict: (conflict) => {
      question = conflict;
      seen.conflict = true;
      seen.asked += 1;
    },
    onRefused: (message) => void seen.refused.push(message),
    onLocked: (reason) => void seen.locked.push(reason),
    onNotKept: (message) => void seen.notKept.push(message),
  });
  const save = (kind: "autosave" | "manual") => (text: ContentDraft, unsaved: boolean) =>
    post.save(text, kind, unsaved).catch(() => "retry" as const);
  const autosave: Autosave<ContentDraft> = createAutosave({
    initial: opened,
    save: save("autosave"),
    park: post.park,
    onStatus: (next) => void (status = next),
    timers: clock,
  });
  const close = autosave.open();

  /** Lets time pass, with everything that is due in it. True when something was. */
  const pass = async (ms: number): Promise<boolean> => {
    const until = now + ms;
    let happened = false;
    for (;;) {
      await settle();
      const due = timers.reduce<(typeof timers)[number] | null>(
        (first, one) => (one.at <= until && (!first || one.at < first.at) ? one : first),
        null,
      );
      if (!due) break;
      clock.clear(due);
      now = due.at;
      happened = true;
      due.run();
    }
    now = until;
    return happened;
  };
  /** Any change to the draft on screen. */
  const edit = (change: (current: ContentDraft) => ContentDraft) => {
    typedAt = now;
    show(change(draft));
  };

  return {
    server,
    seen,
    post,
    pass,
    close,
    edit,
    type: (title: string) => edit((current) => ({ ...current, title })),
    flush: autosave.flush,
    saveVersion: () => autosave.saveNow(save("manual")),
    choose: (side: Side) => {
      const answer = post.choose(side);
      return autosave.saveNow((text, unsaved) => answer(text, unsaved).catch(() => false));
    },
    publish: () => autosave.flushThen(post.move(async (lock) => (await wait(latency()), server.move(lock)))),
    /** What happens to every request from now on. */
    network: (next: Fate | (() => Fate)) => {
      fate = typeof next === "function" ? next : () => next;
    },
    question: () => question,
    draft: () => draft,
    text: () => draft.title,
    typedAgo: () => now - typedAt,
    status: () => status,
    /** What this browser holds, the newest first. */
    parkedDrafts: () => readLocalDrafts(POST).map(({ stored }) => stored.draft),
    parked: () => readLocalDrafts(POST).map(({ stored }) => stored.draft.title),
  };
}

/** Lets every promise that can go on do so first, like a browser does between two events. */
const settle = () => new Promise<void>((resolve) => void setImmediate(resolve));
