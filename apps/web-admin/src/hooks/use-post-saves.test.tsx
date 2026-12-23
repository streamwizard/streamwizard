import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { act, useEffect, useState } from "react";
import { toast } from "sonner";
import type { ReadOnlyReason } from "@repo/cms/edit-lock";
import { createLocalCopy } from "@/lib/cms/editor/local-copy";
import type { ContentDraft } from "@/lib/cms/draft";
import type { PostPage } from "@/lib/cms/editor/post-saves";
import type { SaveDraftResult } from "@/lib/cms/save-draft";
import { installDom } from "@/lib/test-dom";
import { useNewestState } from "./use-newest-state";

const dom = await installDom();

let refreshes = 0;
const realNavigation = await import("next/navigation");
const router = { refresh: () => void refreshes++, push: () => {} };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => router }));

const { BUSY, draftOf, postServer, REFUSED } = await import("@/lib/cms/editor/__fixtures__/post-server");
const actions = await import("@/actions/cms/content");
let server = postServer();
let answer: (() => SaveDraftResult) | null = null;
const saveAction = spyOn(actions, "saveDraftAction").mockImplementation(async (request) =>
  answer ? answer() : server.save(request),
);
const conflictActions = await import("@/actions/cms/conflict");
const keepAction = spyOn(conflictActions, "keepBothAction").mockImplementation(async (request) => server.keepBoth(request));
const trashAction = spyOn(actions, "trashContentAction");
const toasts: string[] = [];
spyOn(toast, "success").mockImplementation((message) => (toasts.push(String(message)), 1));
spyOn(toast, "error").mockImplementation((message) => (toasts.push(String(message)), 1));

const localDraft = await import("@/lib/cms/editor/local-draft");
const { usePostSaves } = await import("./use-post-saves");

let saving: ReturnType<typeof usePostSaves>;
let write: (title: string) => void;
let onScreen: ContentDraft;
function Editor({
  page,
  readOnly = false,
}: {
  page: PostPage;
  readOnly?: boolean;
}) {
  const [copy] = useState(() => createLocalCopy("post", null));
  const [draft, setDraft, newest] = useNewestState(draftOf(""));
  const [locked, setLocked] = useState<ReadOnlyReason | null>(null);
  const current = usePostSaves({
    id: "post",
    type: "blog",
    draft,
    newest,
    show: setDraft,
    page,
    copy,
    readOnly: readOnly || page.inTrash || locked !== null,
    onLocked: setLocked,
    onLeftOut: () => {},
  });
  useEffect(() => {
    write = (title) => setDraft((before) => ({ ...before, title }));
    onScreen = draft;
    saving = current;
  });
  return <p>{current.status}</p>;
}
const parked = () => Object.values({ ...window.localStorage }).map((raw) => JSON.parse(String(raw)).draft.title);
const open = (readOnly?: boolean) => dom.render(<Editor page={server.page()} readOnly={readOnly} />);
const type = (title: string) => act(async () => write(title));

beforeEach(() => {
  server = postServer();
  answer = null;
  refreshes = 0;
  toasts.length = 0;
  saveAction.mockClear();
  window.localStorage.clear();
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  mock.module("next/navigation", () => realNavigation);
  await dom.restore();
});

test("shows where the post is now when someone else moved it, and only then", async () => {
  await open();
  await type("one");
  await act(() => saving.flush());
  expect(refreshes).toBe(0);
  server.someoneMovesIt();
  await type("one two");
  await act(() => saving.flush());
  expect(refreshes).toBe(1);
  expect(server.title()).toBe("one two");
  expect(saving.conflict).toBe(false);
});

test("follows the refreshed page, so the next publish goes through", async () => {
  await open();
  server.someoneMovesIt();
  await act(() => saving.move(server.move));
  expect(refreshes).toBe(1);
  await open();
  const result = await act(() => saving.move(server.move));
  expect(result).toMatchObject({ error: null });
});

test("a failure that can pass stays in the status line, unless a version was asked for", async () => {
  await open();
  answer = () => BUSY;
  await type("one");
  await act(() => saving.flush());
  expect([dom.text(), toasts]).toEqual(["retrying", []]);
  await act(async () => void (await saving.saveVersion()));
  expect(toasts).toEqual(["Couldn't save."]);
  answer = () => {
    throw new TypeError("Failed to fetch");
  };
  await act(() => saving.flush());
  expect([dom.text(), toasts.length]).toEqual(["retrying", 1]);
  await act(async () => void (await saving.saveVersion()));
  expect(toasts).toHaveLength(2);
});

test("a known no, and a tab from before a deploy, say so and don't try again", async () => {
  await open();
  await type("one");
  answer = () => REFUSED;
  await act(() => saving.flush());
  expect([dom.text(), toasts]).toEqual(["error", ["Too long."]]);
  answer = () => {
    throw new UnrecognizedActionError("gone");
  };
  await act(() => saving.flush());
  expect([dom.text(), toasts.length]).toEqual(["error", 2]);
});

test("a page that goes away leaves the text in this browser, and coming back online sends it", async () => {
  await open();
  await type("one");
  expect(parked()).toEqual([]);
  await act(async () => void window.dispatchEvent(new Event("pagehide")));
  expect(parked()).toEqual(["one"]);
  await act(async () => void window.dispatchEvent(new Event("online")));
  expect(server.title()).toBe("one");
  expect(parked()).toEqual([]);
});

describe("leaving the post, which the back button would show as it was opened", () => {
  test("loads the pages again once something was saved", async () => {
    await open();
    await type("one");
    await act(() => saving.flush());
    expect(refreshes).toBe(0);
    await dom.unmount();
    expect(refreshes).toBe(1);
  });

  test("does it again when the last save lands after that", async () => {
    let land = () => {};
    const held = new Promise<void>((resolve) => (land = resolve));
    await open();
    await type("one");
    saveAction.mockImplementationOnce(async (request) => (await held, server.save(request)));
    await dom.unmount();
    const before = refreshes;
    await act(async () => land());
    expect([server.title(), refreshes]).toEqual(["one", before + 1]);
  });

  test("leaves them alone when nothing was saved", async () => {
    await open();
    await dom.unmount();
    expect(refreshes).toBe(0);
  });
});

test("a post in the trash gets no last save", async () => {
  await open();
  await type("one");
  trashAction.mockResolvedValue({ error: null });
  await act(() => saving.trash(true));
  await dom.unmount();
  expect(saveAction).not.toHaveBeenCalled();
});

test("a refused trash shows where the post is now, and the text can still be saved", async () => {
  await open();
  await type("one");
  trashAction.mockResolvedValue({ error: "Someone else changed this post." });
  await act(() => saving.trash(false));
  expect(refreshes).toBe(1);
  await type("one two");
  await act(() => saving.flush());
  expect(server.title()).toBe("one two");
});

test("closing the tab asks first while a save is being tried again", async () => {
  const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  await open();
  answer = () => BUSY;
  await type("one");
  await act(() => saving.flush());
  expect([dom.text(), asks()]).toEqual(["retrying", true]);
  answer = null;
  await act(() => saving.flush());
  expect([dom.text(), asks()]).toEqual(["saved", false]);
});

test("a post that can't be edited is never saved, and leaves nothing behind when nothing was typed", async () => {
  await open(true);
  await act(() => saving.flush());
  await act(async () => void (await saving.saveVersion()));
  await dom.unmount();
  expect(saveAction).not.toHaveBeenCalled();
  expect(parked()).toEqual([]);
});

describe("read-only while someone types", () => {
  /** The page as the server renders it after a refresh. */
  const refresh = () => open();

  test("keeps what isn't saved yet in this browser, on screen, and out of the post", async () => {
    await open();
    await type("one");
    expect(saving.held).toBeNull();
    await open(true);
    expect([saving.held, parked(), onScreen.title]).toEqual([true, ["one"], "one"]);
    await act(() => saving.flush());
    await act(async () => void (await saving.saveVersion()));
    await dom.unmount();
    expect(saveAction).not.toHaveBeenCalled();
    expect(parked()).toEqual(["one"]);
  });

  test("says so when this browser can't keep it", async () => {
    await open();
    await type("one");
    const full = spyOn(localDraft, "writeLocalDraft").mockImplementation(() => false);
    await open(true);
    full.mockRestore();
    expect(saving.held).toBe(false);
  });

  test("a post that went to the trash is looked up once, and saved by itself when it is back", async () => {
    await open();
    server.trash();
    await type("one");
    await act(() => saving.flush());
    expect([saving.held, parked(), refreshes, saveAction.mock.calls.length]).toEqual([true, ["one"], 1, 1]);
    await refresh();
    await act(() => saving.flush());
    expect(saveAction).toHaveBeenCalledTimes(1);
    server.untrash();
    await refresh();
    expect([server.title(), dom.text(), parked()]).toEqual(["one", "saved", []]);
  });

  test("my own trash that didn't leave the page is followed back too", async () => {
    await open();
    trashAction.mockImplementation(async () => (server.trash(), { error: null }));
    await act(() => saving.trash(false));
    await refresh();
    server.untrash();
    await refresh();
    await type("after");
    await act(() => saving.flush());
    expect(server.title()).toBe("after");
  });
});

describe("someone else's save", () => {
  const theirBody = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Theirs" }] }] };

  test("is on screen with mine, says so, and is saved", async () => {
    await open();
    server.someoneSaves((draft) => ({ ...draft, body: theirBody }));
    await type("Mine");
    await act(() => saving.flush());
    expect(onScreen).toMatchObject({ title: "Mine", body: theirBody });
    expect(server.draft()).toMatchObject({ title: "Mine", body: theirBody });
    expect(toasts).toEqual(["Sam also saved this post. Your changes and theirs are both in."]);
    expect([dom.text(), refreshes]).toEqual(["saved", 1]);
    expect(saving.version).toBe(server.page().lockVersion);
    // Rendering again changes nothing back.
    await type("Mine too");
    await act(() => saving.flush());
    expect(server.draft()).toMatchObject({ title: "Mine too", body: theirBody });
  });

  test("of the same field is asked about, and the choice goes through", async () => {
    await open();
    server.someoneSaves("Theirs");
    await type("Mine");
    await act(() => saving.flush());
    expect(saving.question?.clashes).toEqual([{ kind: "field", field: "title" }]);
    expect(toasts).toEqual([]);
    await act(() => saving.choose("theirs"));
    expect([saving.question, saving.choosing, onScreen.title]).toEqual([null, false, "Theirs"]);
    expect(toasts).toEqual(["You're using Sam's version. Yours is under Revisions."]);
    expect(server.versions()).toEqual(["conflict Theirs", "conflict Mine"]);
    // The preview next to the editor stops saying that the post was changed somewhere else.
    expect(saving.version).toBe(server.page().lockVersion);
  });

  test("a choice that can't reach the server leaves the question open", async () => {
    await open();
    server.someoneSaves("Theirs");
    await type("Mine");
    await act(() => saving.flush());
    keepAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(() => saving.choose("theirs"));
    expect([saving.conflict, saving.choosing, onScreen.title]).toEqual([true, false, "Mine"]);
    expect(toasts).toHaveLength(1);
    expect(server.title()).toBe("Theirs");
  });

  test("with something this version can't read is never merged", async () => {
    await open();
    server.someoneSaves((draft) => ({ ...draft, body: { type: "doc", content: [{ type: "from the future" }] } }));
    await type("Mine");
    await act(() => saving.flush());
    expect([dom.text(), onScreen.title, saving.question]).toEqual(["error", "Mine", null]);
    expect(toasts).toEqual(["This post was made with a newer version of the editor. Reload the page to edit it."]);
    expect(server.title()).toBe("");
  });
});
