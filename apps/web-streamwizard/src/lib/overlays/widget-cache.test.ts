import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import type { Widget } from "@/types/widgets";

const actions = await import("@/actions/widgets/widget-library");
const getWidget = spyOn(actions, "getWidget");

const tab = await import("./widget-cache");
// Another browser tab: the same module with its own memory.
const otherTab: typeof tab = await import(`${import.meta.dir}/widget-cache.ts?other-tab`);

const V1 = "2026-01-01T10:00:00.000001+00:00";
const V2 = "2026-01-01T11:00:00+00:00";
let widgetNumber = 0;
const widget = (js: string, updated_at: string, id = `cache-${widgetNumber}`) => ({ id, js, updated_at }) as Widget;

let stop: (() => void) | undefined;
/** Resolves with the first change a tab hears about, or to "nothing" after a while. */
function nextChange(cache: typeof tab) {
  return new Promise<"changed" | "nothing">((resolve) => {
    const timer = setTimeout(() => resolve("nothing"), 200);
    stop = cache.subscribeToWidgets(() => {
      clearTimeout(timer);
      resolve("changed");
    });
  });
}

afterEach(() => {
  stop?.();
  stop = undefined;
  widgetNumber += 1;
  getWidget.mockReset();
});
afterAll(() => getWidget.mockRestore());

test("a save reaches an overlay editor that is open in another tab", async () => {
  otherTab.primeWidgetCache([widget("old", V1)]);
  const changed = nextChange(otherTab);
  tab.cacheSavedWidget(widget("new", V2));
  expect(await changed).toBe("changed");
  expect(otherTab.getCachedWidget(`cache-${widgetNumber}`)?.js).toBe("new");
});

test("a tab that doesn't use the widget keeps nothing of it", async () => {
  const changed = nextChange(otherTab);
  tab.cacheSavedWidget(widget("new", V2));
  expect(await changed).toBe("nothing");
  expect(otherTab.getCachedWidget(`cache-${widgetNumber}`)).toBeUndefined();
});

test("a save made while the widget is being fetched wins from the older answer", async () => {
  const id = `cache-${widgetNumber}`;
  const answer = Promise.withResolvers<Awaited<ReturnType<typeof actions.getWidget>>>();
  getWidget.mockReturnValueOnce(answer.promise);
  const changed = nextChange(otherTab);
  const fetching = otherTab.fetchWidget(id);
  tab.cacheSavedWidget(widget("new", V2));
  expect(await changed).toBe("changed");
  answer.resolve({ data: widget("old", V1), error: null });
  await fetching;
  expect(otherTab.getCachedWidget(id)?.js).toBe("new");
});

test("a newer row replaces the cached one, an older one doesn't", () => {
  const id = `cache-${widgetNumber}`;
  tab.primeWidgetCache([widget("old", V1)]);
  tab.primeWidgetCache([widget("new", V2)]);
  expect(tab.getCachedWidget(id)?.js).toBe("new");
  const kept = tab.getCachedWidget(id);
  tab.primeWidgetCache([widget("old", V1)]);
  // The same object, so nothing on the canvas reloads for it.
  expect(tab.getCachedWidget(id)).toBe(kept);
  expect(tab.newestWidget(widget("old", V1)).js).toBe("new");
});
