import { afterAll, afterEach, expect, test } from "bun:test";
import type { ContentDraft } from "@/lib/cms/draft";
import type { Conflict, Side } from "@/lib/cms/editor/post-saves";
import { mergeDrafts } from "@/lib/cms/editor/merge-drafts";
import { draftOf } from "@/lib/cms/editor/__fixtures__/post-server";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { ConflictBanner } = await import("./conflict-banner");
afterEach(dom.unmount);
afterAll(dom.restore);

const base = draftOf("Before");
const theirDraft = { ...draftOf("Their title"), seoTitle: "Their SEO title", tagIds: ["t"] };
let chosen: Side[] = [];

function conflictWith(kept: boolean): Conflict {
  const sides = (mine: ContentDraft) => mergeDrafts({ type: "blog", base, sent: [], mine, theirs: theirDraft });
  const theirs = {
    draft: theirDraft, names: { tag: { t: "Bitrate" } }, images: {}, lockVersion: 2, contentVersion: 2,
    savedAt: null, by: "Sam", own: false,
  };
  return { theirs, clashes: sides(draftOf("My title")).clashes, sides, kept } as Conflict;
}
const render = ({ mine = "My title", busy = false, kept = true } = {}) => {
  chosen = [];
  return dom.render(
    <ConflictBanner
      type="blog"
      conflict={conflictWith(kept)}
      draft={draftOf(mine)}
      names={{}}
      images={{}}
      busy={busy}
      onChoose={(side) => void chosen.push(side)}
    />,
  );
};

test("says who, what and that nothing is lost, and passes on the choice", async () => {
  await render();
  const alert = document.querySelector("[role=alert]")!;
  expect(alert.textContent).toContain("Sam saved this post while you were editing. You both changed the title.");
  expect(alert.textContent).toContain("nothing has been overwritten");
  await dom.click("Use theirs");
  await dom.click("Keep mine");
  expect(chosen).toEqual(["theirs", "mine"]);
});

test("doesn't promise a copy in the browser that isn't there", async () => {
  await render({ kept: false });
  expect(dom.text()).not.toContain("safe in this browser");
  expect(dom.text()).toContain("Keep this tab open");
});

test("comparing shows what clashed, with the text as it is by then", async () => {
  await render();
  await dom.click("Compare");
  await render({ mine: "Another title" });
  const dialog = document.querySelector("[role=dialog]")!;
  expect(dialog.textContent).toContain("Another");
  expect(dialog.textContent).toContain("Their");
  // In the draft either way, so not something to choose between.
  expect(dialog.textContent).not.toContain("Their SEO title");
  expect(dialog.textContent).not.toContain("Bitrate");
});

test("one choice at a time", async () => {
  await render({ busy: true });
  expect((dom.button("Use theirs") as HTMLButtonElement).disabled).toBe(true);
  expect((dom.button("Keep mine") as HTMLButtonElement).disabled).toBe(true);
});
