import { afterAll, afterEach, expect, test } from "bun:test";
import { emptyDraft } from "@/lib/cms/draft";
import { newLocalDraftKey, readLocalDrafts, writeLocalDraft } from "@/lib/cms/editor/local-draft";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { useContentDraftRecovery } = await import("./use-content-draft-recovery");

const POST = "bbbbbbbb-0000-4000-8000-000000000002";
const draftOf = (title: string) => ({ ...emptyDraft(), title });

let open = false;
function Probe({ server, savedAt }: { server: string; savedAt: string | null }) {
  const post = { type: "blog" as const, draft: draftOf(server), savedAt, lockVersion: 3 };
  open = useContentDraftRecovery(POST, post, () => {}).recovery.open;
  return null;
}

afterEach(dom.unmount);
afterAll(dom.restore);

test("a copy stays on offer when the page is rendered again, with a newer save", async () => {
  writeLocalDraft(newLocalDraftKey(POST), { contentId: POST, lockVersion: 1, baseSavedAt: null, draft: draftOf("only here") } as never);
  await dom.render(<Probe server="server" savedAt={null} />);
  expect(open).toBe(true);
  // A scheduled post going live does this, for one.
  await dom.render(<Probe server="only here" savedAt="2999-01-01T00:00:00+00:00" />);
  expect(open).toBe(true);
  expect(readLocalDrafts(POST).map(({ stored }) => stored.draft.title)).toEqual(["only here"]);
});
