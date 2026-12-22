import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { act, useEffect, useState } from "react";
import { toast } from "sonner";
import { createLocalCopy } from "@/lib/cms/editor/local-copy";
import type { SaveDraftResult } from "@/lib/cms/save-draft";
import { installDom } from "@/lib/test-dom";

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
const trashAction = spyOn(actions, "trashContentAction");
const toasts: string[] = [];
spyOn(toast, "error").mockImplementation((message) => (toasts.push(String(message)), 1));

const { usePostSaves } = await import("./use-post-saves");

let saving: ReturnType<typeof usePostSaves>;
let write: (title: string) => void;
function Editor({
  page,
  readOnly = false,
}: {
  page: { lockVersion: number; contentVersion: number };
  readOnly?: boolean;
}) {
  const [copy] = useState(() => createLocalCopy("post", null));
  const [draft, setDraft] = useState(draftOf(""));
  const current = usePostSaves({ id: "post", type: "blog", draft, page, copy, readOnly, onLeftOut: () => {} });
  useEffect(() => {
    write = (title) => setDraft(draftOf(title));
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

test("a post that can't be edited is neither saved nor kept", async () => {
  await open(true);
  await type("one");
  await act(() => saving.flush());
  await dom.unmount();
  expect(saveAction).not.toHaveBeenCalled();
  expect(parked()).toEqual([]);
});
