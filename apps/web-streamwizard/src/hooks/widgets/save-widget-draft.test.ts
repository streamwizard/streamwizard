import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { Widget } from "@/types/widgets";

const realSonner = { ...(await import("sonner")) };
const shown: string[] = [];
mock.module("sonner", () => ({
  ...realSonner,
  toast: { ...realSonner.toast, error: (text: string) => shown.push(text) },
}));
const actions = await import("@/actions/widgets/widget-library");
const update = spyOn(actions, "updateWidget");
const publish = spyOn(actions, "publishWidgetToLibrary");
const cache = await import("@/lib/overlays/widget-cache");

const { saveWidgetDraft, storedWidget, submitWidgetDraft } = await import("./save-widget-draft");

const V1 = "2026-01-01T10:00:00.000001+00:00";
const V2 = "2026-01-01T11:00:00+00:00";
const V3 = "2026-01-01T12:00:00+00:00";
let widgetNumber = 0;
/** What a freshly opened code editor holds. Another widget each time, since the cache outlives a test. */
const opened = () => storedWidget({ id: `w${++widgetNumber}`, js: "old", html: "<p>", updated_at: V1 } as Widget);

beforeEach(() => {
  shown.length = 0;
  update.mockReset();
  publish.mockReset();
});
afterAll(() => {
  mock.restore();
  mock.module("sonner", () => realSonner);
});

test("a save nobody typed through is up to date", async () => {
  update.mockResolvedValueOnce({ error: null, version: V2 });
  const stored = opened();
  expect(await saveWidgetDraft(stored, { js: "a" }, { current: 3 })).toBe("saved");
  expect(update).toHaveBeenCalledWith(stored.widget.id, { js: "a", version: V1 });
  expect(shown).toEqual([]);
});

test("edits made while the save ran are still unsaved", async () => {
  const revision = { current: 3 };
  update.mockImplementationOnce(async () => {
    revision.current += 1;
    return { error: null };
  });
  expect(await saveWidgetDraft(opened(), { js: "a" }, revision)).toBe("saved-older");
});

test("a refused save shows the server's message", async () => {
  update.mockResolvedValueOnce({ error: "Couldn't save that widget. Try again?" });
  expect(await saveWidgetDraft(opened(), {}, { current: 0 })).toBe("failed");
  expect(shown).toEqual(["Couldn't save that widget. Try again?"]);
});

test("a request without an answer fails the save and says the changes are still there", async () => {
  update.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  expect(await saveWidgetDraft(opened(), {}, { current: 0 })).toBe("failed");
  expect(shown).toHaveLength(1);
  expect(shown[0]).toContain("still in the editor");
});

test("each save is based on the one before it, also when two are asked for at once", async () => {
  update.mockResolvedValueOnce({ error: null, version: V2 }).mockResolvedValueOnce({ error: null, version: V3 });
  const stored = opened();
  await Promise.all([
    saveWidgetDraft(stored, { js: "a" }, { current: 1 }),
    saveWidgetDraft(stored, { js: "b" }, { current: 2 }),
  ]);
  expect(update.mock.calls.map(([, updates]) => updates)).toEqual([
    { js: "a", version: V1 },
    { js: "b", version: V2 },
  ]);
  expect(stored.version).toBe(V3);
});

test("a save that got no answer goes once more before the next one", async () => {
  const stored = opened();
  update.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await saveWidgetDraft(stored, { js: "a" }, { current: 1 });

  // It had arrived: the server recognises it and gives its version.
  update.mockResolvedValueOnce({ error: null, version: V2 }).mockResolvedValueOnce({ error: null, version: V3 });
  expect(await saveWidgetDraft(stored, { js: "b" }, { current: 2 })).toBe("saved");
  expect(update.mock.calls.slice(1).map(([, updates]) => updates)).toEqual([
    { js: "a", version: V1 },
    { js: "b", version: V2 },
  ]);
});

test("a server that answers without a version gets the next save without the check", async () => {
  const stored = opened();
  update.mockResolvedValue({ error: null });
  await saveWidgetDraft(stored, { js: "a" }, { current: 1 });
  await saveWidgetDraft(stored, { js: "b" }, { current: 2 });
  expect(update.mock.calls[1]![1]).toEqual({ js: "b", version: undefined });
});

test("the overlay editor gets the code that was saved, not the code that was refused", async () => {
  const stored = opened();
  cache.primeWidgetCache([stored.widget]);

  update.mockResolvedValueOnce({ error: "That source file is too long" });
  await saveWidgetDraft(stored, { js: "refused" }, { current: 1 });
  expect(cache.getCachedWidget(stored.widget.id)?.js).toBe("old");

  update.mockResolvedValueOnce({ error: null, version: V2 });
  await saveWidgetDraft(stored, { js: "new" }, { current: 2 });
  expect(cache.getCachedWidget(stored.widget.id)).toMatchObject({ js: "new", html: "<p>", updated_at: V2 });
});

const LISTING = { title: "Counter", description: "Counts", tags: ["irl"] };

test("unsaved code is stored before the widget is submitted", async () => {
  const stored = opened();
  let inDatabase = "old";
  let submitted = "";
  update.mockImplementationOnce(async (_id, { js }) => {
    inDatabase = js!;
    return { error: null, version: V2 };
  });
  // As the real one: it copies the stored widget.
  publish.mockImplementationOnce(async () => {
    submitted = inDatabase;
    return { error: null };
  });
  const save = async () => (await saveWidgetDraft(stored, { js: "in the editor" }, { current: 1 })) !== "failed";
  expect(await submitWidgetDraft(stored, LISTING, save)).toBe(true);
  expect(submitted).toBe("in the editor");
  expect(publish).toHaveBeenCalledWith(stored.widget.id, { ...LISTING, version: V2 });
  expect(shown).toEqual([]);
});

test("nothing is submitted when the save is refused, and only that is said", async () => {
  const stored = opened();
  update.mockResolvedValueOnce({ error: "This widget was saved somewhere else" });
  const save = async () => (await saveWidgetDraft(stored, { js: "a" }, { current: 1 })) !== "failed";
  expect(await submitWidgetDraft(stored, LISTING, save)).toBe(false);
  expect(publish).not.toHaveBeenCalled();
  expect(shown).toEqual(["This widget was saved somewhere else"]);
});

test("without unsaved changes the widget is submitted as it was opened", async () => {
  publish.mockResolvedValueOnce({ error: "Give the listing a title" });
  const stored = opened();
  expect(await submitWidgetDraft(stored, LISTING, null)).toBe(false);
  expect(update).not.toHaveBeenCalled();
  expect(publish).toHaveBeenCalledWith(stored.widget.id, { ...LISTING, version: V1 });
  expect(shown).toEqual(["Give the listing a title"]);
});
