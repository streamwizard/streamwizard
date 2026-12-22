import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { toast } from "sonner";
import type { ShownProposal } from "@/actions/cms/proposals";
import { emptyDraft } from "@/lib/cms/draft";
import { compareContent } from "@/lib/cms/revisions/compare-content";
import { installDom } from "@/lib/test-dom";
import type { CmsProposal } from "@/types/cms";

// The button and the dialog. What a change does to the text is in
// merge-drafts.test.ts, the queue the dialog uses in use-post-saves.

const dom = await installDom();
const router = { refresh: mock() };
const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => router }));

const shown: ShownProposal = {
  contentVersion: 4,
  guide: false,
  older: false,
  clashes: [],
  canKeep: true,
  diff: compareContent({ ...emptyDraft(), title: "Old" }, { ...emptyDraft(), title: "New" }),
  names: {},
  images: {},
};
let answer: { error: string | null; proposal: ShownProposal | null };
const actions = await import("@/actions/cms/proposals");
const show = spyOn(actions, "showProposalAction").mockImplementation(async () => answer);
const take = spyOn(actions, "takeProposalAction").mockImplementation(async () => ({ error: null, lockVersion: 10, notes: [] }));
const dismiss = spyOn(actions, "dismissProposalAction").mockImplementation(async () => ({ error: null }));
const toasts: string[] = [];
const spies = (["success", "error"] as const).map((kind) =>
  spyOn(toast, kind).mockImplementation((message) => toasts.push(String(message))),
);
const { ProposedChanges } = await import("./proposed-changes");

const proposal = (id: string): CmsProposal => ({
  id, agent: "Claude", owner: { name: "Alex", avatarUrl: null }, note: "Clearer", createdAt: "2026-12-22T10:00:00Z",
});
const replaced: [string, number | null][] = [];
let saved = true;
let refused: string | null = null;
const saving = {
  flush: async () => saved,
  move: async <R,>(action: (lockVersion: number) => Promise<R>) =>
    refused === null ? action(9) : { error: refused, lockVersion: null as null },
};
const render = (ids: string[], readOnly = false) =>
  dom.render(
    <ProposedChanges
      proposals={ids.map(proposal)}
      saving={saving}
      replaceDraft={(what, job) => void job().then((lockVersion) => replaced.push([what, lockVersion]))}
      goesLiveAt={null}
      disabled={false}
      readOnly={readOnly}
    />,
  );
const click = async (name: string) => {
  await dom.click(name);
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
};

beforeEach(() => {
  answer = { error: null, proposal: shown };
  saved = true;
  refused = null;
  toasts.length = replaced.length = 0;
  for (const spy of [show, take, dismiss, router.refresh]) spy.mockClear();
});
afterEach(() => dom.unmount());
afterAll(async () => {
  for (const spy of [...spies, show, take, dismiss]) spy.mockRestore();
  mock.restore();
  await dom.restore();
});

test("nothing is shown without a proposal", async () => {
  await render([]);
  expect(document.querySelector("button")).toBeNull();
});

test("taking one over goes through the save queue, with the text it was compared with", async () => {
  await render(["1"]);
  await click("1 proposed change");
  for (const part of ["Claude, Alex's agent", "Clearer", "Title"]) expect(document.body.textContent).toContain(part);
  expect(document.body.textContent).not.toContain("older version");
  await click("Take over");
  expect(take.mock.calls).toEqual([[{ id: "1", lockVersion: 9, contentVersion: 4, replaceNewer: false }]]);
  expect(replaced).toEqual([["proposal", 10]]);
  expect(document.querySelector("[role=dialog]")).toBeNull();
});

test("a change on an older version says so, and replaces newer text only when ticked", async () => {
  answer.proposal = { ...shown, older: true, clashes: ["Title"], canKeep: false };
  await render(["1"]);
  await click("1 proposed change");
  expect(document.body.textContent).toContain("older version of the text. These parts changed since, and stay as they are now:Title");
  expect((dom.button("Take over") as HTMLButtonElement).disabled).toBe(true);
  await act(async () => document.querySelector<HTMLElement>("[role=checkbox]")!.click());
  await click("Take over");
  expect(take.mock.calls[0]![0].replaceNewer).toBe(true);
});

test("dismissing leaves the text alone and moves on to the next one", async () => {
  await render(["1", "2"]);
  await click("2 proposed changes");
  await click("Dismiss");
  expect(dismiss.mock.calls).toEqual([["1"]]);
  expect(document.body.textContent).toContain("1 proposed change");
  expect(take).not.toHaveBeenCalled();
  expect(replaced).toEqual([]);
});

test("someone else's changes came in with the last save: nothing is taken over, and it says why", async () => {
  await render(["1"]);
  await click("1 proposed change");
  refused = "Sam's changes were just added. Check them, then try again.";
  await click("Take over");
  expect(take).not.toHaveBeenCalled();
  expect(replaced).toEqual([["proposal", null]]);
  expect(toasts).toEqual([refused]);
  expect(document.body.textContent).toContain("1 proposed change");
});

test("in a post that can't be edited nothing can be taken over, also not from an open change", async () => {
  await render(["1"]);
  await click("1 proposed change");
  await render(["1"], true);
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(dom.button("1 proposed change").disabled).toBe(true);
  // One that was still loading then doesn't open either.
  await render(["1"]);
  await click("1 proposed change");
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
});

test("nothing opens while the last edits aren't saved, or when someone decided already", async () => {
  await render(["1"]);
  saved = false;
  await click("1 proposed change");
  expect(show).not.toHaveBeenCalled();
  saved = true;
  answer = { error: "Someone already decided.", proposal: null };
  await click("1 proposed change");
  expect(toasts).toEqual(["Save first: the change is compared with the saved draft.", "Someone already decided."]);
  expect(router.refresh).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[role=dialog]")).toBeNull();
});
