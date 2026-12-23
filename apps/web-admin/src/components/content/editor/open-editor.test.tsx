import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, useEffect, useState } from "react";
import { toast } from "sonner";
import type { ContentEditorProps } from "@/components/content/editor/content-editor";
import { createLocalCopy } from "@/lib/cms/editor/local-copy";
import { readLocalDrafts } from "@/lib/cms/editor/local-draft";
import { installDom } from "@/lib/test-dom";

// Discarding the changes of a post that is open, with the queue its saves go
// through. The editor around it is a stand-in: a title and the dialog.

const dom = await installDom();
const POST = "post";
const LIVE = "Live title";

let refreshes = 0;
const realNavigation = await import("next/navigation");
const router = { refresh: () => void refreshes++, push: () => {} };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => router }));

const { draftOf, postServer } = await import("@/lib/cms/editor/__fixtures__/post-server");
const contentActions = await import("@/actions/cms/content");
const revisionActions = await import("@/actions/cms/revisions");
const editorModule = await import("./content-editor");
const presence = await import("@/lib/cms/presence/presence-channel");
spyOn(presence, "openPresence").mockImplementation(() => ({ typed() {}, close() {} }));

let server = postServer();
/** The titles of the drafts that were replaced, as the history has them. */
let kept: string[] = [];
let saves: "work" | "fail" = "work";
/** Holds an answer back until the test lets it go. */
let hold: Promise<void> | null = null;
/** How long every save takes, in ms. */
let saveDelay = 0;
spyOn(contentActions, "saveDraftAction").mockImplementation(async (request) => {
  await hold;
  if (saveDelay) await new Promise((resolve) => realSetTimeout(resolve, saveDelay));
  if (saves === "fail") throw new TypeError("Failed to fetch");
  return server.save(request);
});
/** Both put other text in the draft, and keep the draft they replace. */
const replace = (lockVersion: number, title: string) => {
  if (lockVersion !== server.page().lockVersion)
    return { error: "The post changed since you opened it.", lockVersion: null };
  if (server.title() !== title) kept.push(server.title());
  server.someoneSaves(title);
  return { error: null, lockVersion: server.page().lockVersion };
};
const discardAction = spyOn(revisionActions, "discardChangesAction").mockImplementation(async ({ lockVersion }) => {
  const same = server.title() === LIVE;
  const result = replace(lockVersion, LIVE);
  return {
    ...result,
    keptRevisionId: result.error || same ? null : server.title() && kept.at(-1)!,
    notes: ["A note."],
  };
});
spyOn(contentActions, "restoreRevisionAction").mockImplementation(async (_id, lockVersion, revisionId) => ({
  ...replace(lockVersion, revisionId),
  notes: [],
}));

/** The long wait for the page runs out when the test says so. */
const LONG_WAIT = 10_000;
let runOut: (() => void) | null = null;
const realSetTimeout = globalThis.setTimeout;
spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
  if (ms !== LONG_WAIT) return realSetTimeout(run, ms, ...rest);
  runOut = run;
  return 0;
}) as typeof setTimeout);

let toasts: string[] = [];
let undo: (() => void) | null = null;
for (const kind of ["success", "error", "warning"] as const)
  spyOn(toast, kind).mockImplementation((message, options) => {
    toasts.push(String(message));
    if (kind === "success") undo = (options?.action as { onClick: () => void } | undefined)?.onClick ?? null;
    return 1;
  });

const { useDiscardChanges } = await import("@/hooks/use-discard-changes");
const { REPLACEMENT_WAIT_MS } = await import("@/hooks/use-draft-replacement");
const { useHeldDraft } = await import("@/hooks/use-held-draft");
const { useDiscarded } = await import("@/hooks/use-discarded");
const { DiscardDialog } = await import("@/components/content/discard-dialog");
const { usePostSaves } = await import("@/hooks/use-post-saves");
const { useNewestState } = await import("@/hooks/use-newest-state");
const { takeHandoff } = await import("@/lib/cms/editor/handoff");

let write: (title: string) => void;
let opened: string[] = [];
function FakeEditor({
  initial,
  lockVersion,
  contentVersion,
  inTrash,
  replaceDraft,
  replacing,
  beside,
  setBeside,
}: ContentEditorProps) {
  const [copy] = useState(() => createLocalCopy(POST, null));
  const [draft, setDraft, newest] = useNewestState(initial);
  const page = { lockVersion, contentVersion, inTrash };
  const saving = usePostSaves({
    id: POST,
    type: "blog",
    ...useHeldDraft({ draft, newest, show: setDraft }, replacing),
    page,
    copy,
    readOnly: false,
    onLocked: () => {},
    onLeftOut: () => {},
  });
  const discard = useDiscardChanges(POST, saving.move, replaceDraft);
  useDiscarded(POST, saving.move, replaceDraft);
  useEffect(() => {
    write = (title) => setDraft(draftOf(title));
  });
  useEffect(() => void opened.push(initial.title), [initial.title]);
  return (
    <>
      <p data-title>{draft.title}</p>
      <button onClick={() => discard.setOpen(true)}>Open dialog</button>
      <button onClick={() => setBeside(true)}>Preview</button>
      {beside && <p data-preview>{saving.version}</p>}
      <DiscardDialog {...discard} planned={false} />
    </>
  );
}
spyOn(editorModule, "ContentEditor").mockImplementation(FakeEditor);
const { OpenEditor } = await import("./open-editor");

/** The page as the server renders it now. */
const load = () =>
  dom.render(<OpenEditor {...({ initial: draftOf(server.title()), ...server.page() } as ContentEditorProps)} />);
const type = (title: string) => act(async () => write(title));
const title = () => document.querySelector("[data-title]")?.textContent;
const dialog = () => document.querySelector("[role=alertdialog]")?.textContent ?? "";
const waitTooLong = () => act(async () => runOut!());
/** Whether the browser would ask before leaving. */
const asksToStay = () => {
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  return leaving.defaultPrevented;
};
const discard = async () => {
  await dom.click("Open dialog");
  await dom.click("Discard changes");
};

beforeEach(() => {
  server = postServer();
  kept = [];
  server.someoneSaves("Edited title");
  saves = "work";
  hold = null;
  saveDelay = 0;
  refreshes = 0;
  toasts = [];
  undo = null;
  opened = [];
  runOut = null;
  discardAction.mockClear();
  window.localStorage.clear();
  takeHandoff(POST, "discarded");
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  mock.module("next/navigation", () => realNavigation);
  await dom.restore();
});

test("what was just typed is saved and kept, then the editor opens on what is on the site", async () => {
  await load();
  await type("Edited title, just now");
  await discard();
  expect(kept).toEqual(["Edited title, just now"]);
  // Until the page has the other text, nobody can type into this one.
  expect([title(), refreshes]).toEqual(["Edited title, just now", 1]);
  expect(dialog()).toContain("Discarding your changes…");
  await load();
  expect(title()).toBe(LIVE);
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(toasts).toEqual(["Changes discarded. Your draft is what's on the site again.", "A note."]);
});

test("the preview next to the editor stays open, on the version it is now", async () => {
  await load();
  await dom.click("Preview");
  await discard();
  await load();
  expect(document.querySelector("[data-preview]")?.textContent).toBe(String(server.page().lockVersion));
});

test("the new editor saves on top of the live text, and the old one leaves nothing behind", async () => {
  await load();
  await discard();
  await load();
  await type("Live title, edited");
  await dom.unmount();
  expect(server.title()).toBe("Live title, edited");
  expect(readLocalDrafts(POST)).toEqual([]);
});

test("a save that is still on its way lands first, so it can't bring the text back", async () => {
  let arrive = () => {};
  hold = new Promise((resolve) => (arrive = resolve));
  await load();
  await type("On its way");
  // Leaving for another window and back sends it now.
  await act(async () => void window.dispatchEvent(new Event("online")));
  await discard();
  expect(discardAction).not.toHaveBeenCalled();
  await act(async () => arrive());
  expect(server.landed).toEqual(["On its way"]);
  expect([server.title(), kept]).toEqual([LIVE, ["On its way"]]);
});

test("nothing is discarded while the last changes can't be saved", async () => {
  await load();
  saves = "fail";
  await type("Only here");
  await discard();
  expect(discardAction).not.toHaveBeenCalled();
  expect([title(), server.title()]).toEqual(["Only here", "Edited title"]);
  expect(toasts).toEqual(["Couldn't save your last changes, so nothing was discarded."]);
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
});

test("a post someone else changed is refused, and the text stays", async () => {
  await load();
  server.someoneMovesIt();
  await discard();
  expect([title(), server.title()]).toEqual(["Edited title", "Edited title"]);
  expect(toasts).toEqual(["The post changed since you opened it."]);
});

test("someone else's changes that just came in stop it, so they are read first", async () => {
  await load();
  server.someoneSaves((draft) => ({ ...draft, summary: "Theirs" }));
  await type("Mine");
  await discard();
  expect(discardAction).not.toHaveBeenCalled();
  expect(server.draft()).toMatchObject({ title: "Mine", summary: "Theirs" });
  expect(toasts).toContain("Sam's changes were just added. Check them, then try again.");
});

test("while a discard waits, someone else's changes that came in aren't saved over", async () => {
  await load();
  server.someoneSaves((draft) => ({ ...draft, summary: "Theirs" }));
  await type("Mine");
  const landed = server.landed.length;
  saveDelay = 50;
  await discard();
  // The page that a merge asks for comes in while the merged text is on its way.
  await act(() => new Promise((resolve) => realSetTimeout(resolve, 70)));
  await load();
  await act(() => new Promise((resolve) => realSetTimeout(resolve, 200)));
  expect(server.landed.slice(landed)).toEqual(["Mine"]);
  expect(server.draft()).toMatchObject({ title: "Mine", summary: "Theirs" });
});

test("Undo brings the discarded draft back, and keeps what was typed since", async () => {
  await load();
  await discard();
  await load();
  await type("Typed after it");
  await act(async () => undo!());
  await load();
  expect([title(), server.title()]).toEqual(["Edited title", "Edited title"]);
  expect(kept).toEqual(["Edited title", "Typed after it"]);
  expect(toasts.at(-1)).toBe("Your changes are back.");
});

test("a draft that is the same already says so, without Undo", async () => {
  server.someoneSaves(LIVE);
  await load();
  await discard();
  await load();
  expect([toasts[0], undo]).toEqual(["Your draft already matched the site.", null]);
});

test("when the live text never arrives, it says what is true and offers a reload", async () => {
  expect(REPLACEMENT_WAIT_MS).toBe(LONG_WAIT);
  await load();
  await discard();
  await waitTooLong();
  expect(dialog()).toContain("Your changes are discarded");
  expect(dom.button("Reload the page").disabled).toBe(false);
  // It can still arrive.
  await load();
  expect([title(), dialog()]).toEqual([LIVE, ""]);
});

test("the old text isn't saved, kept or warned about once it is replaced", async () => {
  await load();
  await discard();
  const { landed } = server;
  await type("A late change");
  await act(() => new Promise((resolve) => realSetTimeout(resolve, 1100)));
  expect([server.title(), landed, asksToStay(), readLocalDrafts(POST)]).toEqual([LIVE, [], false, []]);
  await dom.unmount();
  expect([server.title(), readLocalDrafts(POST)]).toEqual([LIVE, []]);
});

test("Undo keeps the text out of reach until the draft is back, and gives up waiting too", async () => {
  await load();
  await discard();
  await load();
  await act(async () => undo!());
  expect(dialog()).toContain("Bringing your changes back…");
  await waitTooLong();
  expect(dialog()).toContain("Your changes are back");
  expect(dom.button("Reload the page").disabled).toBe(false);
  await type("A late change");
  expect([server.title(), asksToStay()]).toEqual(["Edited title", false]);
});

test("without an answer it doesn't claim that it worked, and unsaved text still counts", async () => {
  let arrive = () => {};
  await load();
  hold = new Promise((resolve) => (arrive = resolve));
  await type("On its way");
  await discard();
  await waitTooLong();
  expect(dialog()).toContain("No answer yet");
  expect(asksToStay()).toBe(true);
  await act(async () => arrive());
  expect(dialog()).toContain("Discarding your changes…");
});

test("a discard that fails gives the editor back, and typing is saved again", async () => {
  await load();
  server.someoneMovesIt();
  await discard();
  expect(dialog()).toBe("");
  await type("Typing on");
  expect(asksToStay()).toBe(true);
  await dom.unmount();
  expect(server.title()).toBe("Typing on");
});

test("a refresh for anything else leaves the editor open as it is", async () => {
  await load();
  await type("Typing");
  server.someoneMovesIt();
  await load();
  expect([title(), opened]).toEqual(["Typing", ["Edited title"]]);
});
