import { afterAll, afterEach, expect, test } from "bun:test";
import { emptyDraft } from "@/lib/cms/draft";
import { readLocalDraft, writeLocalDraft } from "@/lib/cms/editor/local-draft";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { useContentDraftRecovery } = await import("./use-content-draft-recovery");

const BEFORE = "2026-12-22T10:00:00+00:00";
const LATER = "2999-01-01T00:00:00+00:00";

let open = false;
function Probe({ id, savedAt }: { id: string; savedAt: string }) {
  open = useContentDraftRecovery(id, savedAt, () => {}).open;
  return null;
}

afterEach(dom.unmount);
afterAll(dom.restore);

test("the page being rendered again doesn't throw away the copy that is being offered", async () => {
  writeLocalDraft("offered", { ...emptyDraft(), title: "Never saved" }, 1);
  await dom.render(<Probe id="offered" savedAt={BEFORE} />);
  expect(open).toBe(true);
  // A scheduled post going live renders the page again, with a newer time.
  await dom.render(<Probe id="offered" savedAt={LATER} />);
  expect(open).toBe(true);
  expect(readLocalDraft("offered")?.draft.title).toBe("Never saved");
});

test("a copy older than what the server had when the editor opened is dropped", async () => {
  writeLocalDraft("stale", { ...emptyDraft(), title: "Old" }, 1);
  await dom.render(<Probe id="stale" savedAt={LATER} />);
  expect(open).toBe(false);
  expect(readLocalDraft("stale")).toBeNull();
});
