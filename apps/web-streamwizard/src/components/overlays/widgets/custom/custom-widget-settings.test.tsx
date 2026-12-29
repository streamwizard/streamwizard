import { afterAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { OverlayItem } from "@repo/ui/components/overlay/types/item";
import type { Widget } from "@/types/widgets";

const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...realNavigation,
  usePathname: () => "/dashboard/overlays/1/edit",
  useSearchParams: () => new URLSearchParams(),
}));
afterAll(() => {
  mock.module("next/navigation", () => realNavigation);
});

const { CustomWidgetSettings } = await import("./custom-widget-settings");
const { primeWidgetCache } = await import("@/lib/overlays/widget-cache");

test("a stored widget with a field that can't be drawn still shows its other fields", () => {
  primeWidgetCache([
    {
      id: "widget-1",
      name: "Goal",
      updated_at: "2026-12-01T00:00:00.000Z",
      fields: {
        title: { type: "text", label: "Title", value: "Hi" },
        side: { type: "dropdown", label: "Side", value: "left", options: { left: "Left", right: "Right" } },
        broken: { type: "dropdown", label: "Broken", value: "a", options: "a,b" },
      },
    } as unknown as Widget,
  ]);
  const item = { id: "item-1", config: { widget_id: "widget-1", field_values: {} } } as unknown as OverlayItem;

  const html = renderToStaticMarkup(<CustomWidgetSettings item={item} updateItem={() => {}} clipFolders={[]} />);

  expect(html).toContain("Title");
  expect(html).toContain("Side");
  expect(html).not.toContain("Broken");
});
