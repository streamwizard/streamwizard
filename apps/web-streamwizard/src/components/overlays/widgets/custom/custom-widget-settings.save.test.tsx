import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { SaveOverlayResult } from "@/actions/overlays/items";
import type { getOrCreateWidgetInstance } from "@/actions/widgets/widget-library";
import type { Widget } from "@/types/widgets";
import { asCustomWidgetConfig } from "@repo/ui/components/overlay/types/item";
import { Window } from "happy-dom";
import { act } from "react";

// Placing a custom widget and saving once. The panel then looks up the row that
// belongs to the widget, and that may not turn a saved overlay into unsaved work.

const WIDGET_ID = "00000000-0000-4000-8000-000000000001";

// React and Radix look for a DOM when they are first imported.
const window = new Window({ url: "http://localhost/" });
const scope = globalThis as unknown as Record<string, unknown>;
const GLOBALS = ["window", "document", "navigator", "Node", "Element", "HTMLElement", "DocumentFragment", "MutationObserver", "CustomEvent", "Event", "getComputedStyle", "localStorage", "sessionStorage"] as const;
const before = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(scope, name)] as const);
for (const name of GLOBALS) Object.defineProperty(scope, name, { value: name === "window" ? window : window[name], configurable: true, writable: true });
scope.IS_REACT_ACT_ENVIRONMENT = true;

const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...realNavigation,
  usePathname: () => "/dashboard/overlays/scene-1/edit",
  useSearchParams: () => new URLSearchParams(),
}));

const lookUp = spyOn(await import("@/actions/widgets/widget-library"), "getOrCreateWidgetInstance").mockImplementation(async () => ({
  data: { id: "instance-1", field_values: {} } as Awaited<ReturnType<typeof getOrCreateWidgetInstance>>["data"],
  error: null,
}));
const { useOverlayStore } = await import("@/stores/overlay-editor-store");
const { makeScene } = await import("@/stores/overlay-editor-store.test-kit");
let version = 1;
const save = spyOn(await import("@/actions/overlays/items"), "saveAllOverlayItems").mockImplementation(
  async (_id, items): Promise<SaveOverlayResult> => ({ success: true, error: null, data: { ...makeScene(structuredClone(items)), version: `v${++version}` } }),
);
spyOn((await import("sonner")).toast, "success").mockReturnValue(1);

const { createRoot } = await import("react-dom/client");
const { CustomWidgetSettings } = await import("./custom-widget-settings");
const { primeWidgetCache } = await import("@/lib/overlays/widget-cache");
const { readOverlayDrafts } = await import("@/lib/overlays/overlay-draft");
const { saveOpenOverlay } = await import("@/lib/overlays/save-open-overlay");

const editor = () => useOverlayStore.getState();
const placed = () => editor().scene!.items[0]!;

/** The panel on the item that is selected, as the inspector shows it. */
function Panel() {
  const item = useOverlayStore((state) => state.scene?.items[0]);
  return item ? <CustomWidgetSettings item={item} updateItem={editor().updateItem} clipFolders={[]} /> : null;
}
const root = createRoot(document.body.appendChild(document.createElement("div")));

beforeEach(() => {
  editor().setScene(makeScene([]));
  primeWidgetCache([{ id: WIDGET_ID, name: "Goal", updated_at: "2026-12-01T00:00:00.000Z", fields: {} } as unknown as Widget]);
});
afterAll(async () => {
  await act(async () => root.unmount());
  mock.restore();
  mock.module("next/navigation", () => realNavigation);
  for (const [name, descriptor] of before) {
    if (descriptor) Object.defineProperty(scope, name, descriptor);
    else delete scope[name];
  }
  delete scope.IS_REACT_ACT_ENVIRONMENT;
  await window.happyDOM.close();
});

test("one save is enough for a new custom widget, and its row goes along with the next one", async () => {
  await act(async () => editor().addCustomWidget(WIDGET_ID));
  await act(async () => root.render(<Panel />));
  expect(editor().isDirty).toBe(true);
  expect(lookUp).not.toHaveBeenCalled();

  await act(async () => saveOpenOverlay());
  expect(lookUp).toHaveBeenCalledWith(placed().id, WIDGET_ID);
  expect(asCustomWidgetConfig(placed().config).instance_id).toBe("instance-1");
  // What the button, the warning on leaving and the offer after a reload go by.
  expect(editor().isDirty).toBe(false);
  expect(readOverlayDrafts("scene-1")).toEqual([]);

  await act(async () => editor().renameItem(placed().id, "Follower goal"));
  expect(editor().isDirty).toBe(true);
  await act(async () => saveOpenOverlay());
  expect(save).toHaveBeenCalledTimes(2);
  expect(asCustomWidgetConfig(save.mock.calls[1]![1][0]!.config).instance_id).toBe("instance-1");
  expect(editor().isDirty).toBe(false);
});
