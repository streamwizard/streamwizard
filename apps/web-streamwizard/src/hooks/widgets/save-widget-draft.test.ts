import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

const realSonner = { ...(await import("sonner")) };
const shown: string[] = [];
mock.module("sonner", () => ({
  ...realSonner,
  toast: { ...realSonner.toast, error: (text: string) => shown.push(text) },
}));
const update = spyOn(await import("@/actions/widgets/widget-library"), "updateWidget");

const { saveWidgetDraft } = await import("./save-widget-draft");

beforeEach(() => {
  shown.length = 0;
});
afterAll(() => {
  mock.restore();
  mock.module("sonner", () => realSonner);
});

test("a save nobody typed through is up to date", async () => {
  update.mockResolvedValueOnce({ error: null });
  expect(await saveWidgetDraft("w1", { js: "a" }, { current: 3 })).toBe("saved");
  expect(update).toHaveBeenCalledWith("w1", { js: "a" });
  expect(shown).toEqual([]);
});

test("edits made while the save ran are still unsaved", async () => {
  const revision = { current: 3 };
  update.mockImplementationOnce(async () => {
    revision.current += 1;
    return { error: null };
  });
  expect(await saveWidgetDraft("w1", { js: "a" }, revision)).toBe("saved-older");
});

test("a refused save shows the server's message", async () => {
  update.mockResolvedValueOnce({ error: "Couldn't save that widget. Try again?" });
  expect(await saveWidgetDraft("w1", {}, { current: 0 })).toBe("failed");
  expect(shown).toEqual(["Couldn't save that widget. Try again?"]);
});

test("a request without an answer fails the save and says the changes are still there", async () => {
  update.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  expect(await saveWidgetDraft("w1", {}, { current: 0 })).toBe("failed");
  expect(shown).toHaveLength(1);
  expect(shown[0]).toContain("still in the editor");
});
