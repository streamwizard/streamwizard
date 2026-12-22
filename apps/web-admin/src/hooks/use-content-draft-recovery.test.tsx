import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { toast } from "sonner";
import type { ContentDraft } from "@/lib/cms/draft";
import { newLocalDraftKey, readLocalDrafts, writeLocalDraft } from "@/lib/cms/editor/local-draft";
import { draftOf } from "@/lib/cms/editor/__fixtures__/post-server";
import { installDom } from "@/lib/test-dom";

// A copy in this browser that never reached the server, turned down.

const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const dom = await installDom();
const actions = await import("@/actions/cms/conflict");
const keepAction = spyOn(actions, "keepBothAction");
let told: string[] = [];
let press: (() => void) | null = null;
spyOn(toast, "success").mockImplementation((message) => (told.push(String(message)), 1));
spyOn(toast, "error").mockImplementation((message, data) => {
  told.push(String(message));
  press = (data?.action as { onClick: () => void } | undefined)?.onClick ?? null;
  return 1;
});
const { useContentDraftRecovery } = await import("./use-content-draft-recovery");

let restored: ContentDraft[] = [];
function Harness({ server = "server", savedAt = null }: { server?: string; savedAt?: string | null }) {
  const post = { type: "blog" as const, draft: draftOf(server), savedAt, lockVersion: 3 };
  const { recovery } = useContentDraftRecovery(POST, post, (draft) => void restored.push(draft));
  return recovery.open ? <button onClick={recovery.onDiscard}>Discard</button> : <p>closed</p>;
}
const titles = () => readLocalDrafts(POST).map(({ stored }) => stored.draft.title);
async function openWith(title: string) {
  writeLocalDraft(newLocalDraftKey(POST), { contentId: POST, lockVersion: 1, baseSavedAt: null, draft: draftOf(title) } as never);
  await dom.render(<Harness />);
}

beforeEach(() => {
  told = [];
  press = null;
  restored = [];
  keepAction.mockReset();
  window.localStorage.clear();
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("goes to the history first, and only then out of the browser", async () => {
  let answer: (result: { error: null; theirs: null; final: boolean }) => void = () => {};
  keepAction.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  await openWith("only here");
  await dom.click("Discard");
  expect([dom.text(), titles()]).toEqual(["closed", ["only here"]]);
  expect(keepAction.mock.calls[0]![0]).toMatchObject({ id: POST, contentVersion: null, draft: { title: "only here" } });
  await act(async () => answer({ error: null, theirs: null, final: false }));
  expect([titles(), told]).toEqual([[], ["Your other changes are under Revisions."]]);
});

test("stays in the browser when the history can't take it, until someone deletes it", async () => {
  keepAction.mockResolvedValue({ error: "Try again?", theirs: null, final: false });
  await openWith("only here");
  await dom.click("Discard");
  expect(titles()).toEqual(["only here"]);
  expect(told[0]).toContain("still in this browser");
  await act(async () => press!());
  expect(titles()).toEqual([]);
});

test("stays in the browser without a connection", async () => {
  keepAction.mockRejectedValue(new TypeError("Failed to fetch"));
  await openWith("only here");
  await dom.click("Discard");
  expect([titles(), told.length]).toEqual([["only here"], 1]);
});

test("stays on offer when the page is rendered again, with a newer save", async () => {
  await openWith("only here");
  // A scheduled post going live does this, for one.
  await dom.render(<Harness server="only here" savedAt="2999-01-01T00:00:00+00:00" />);
  expect([dom.text(), titles()]).toEqual(["Discard", ["only here"]]);
});
