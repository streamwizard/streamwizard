import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { installDom, later } from "../../../../../test/dom";

const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...navigation, useRouter: () => ({ push: () => {} }) }));

const dom = await installDom();
const actions = await import("@/actions/widgets/widget-library");
const getWidgets = spyOn(actions, "getWidgets");
spyOn(actions, "getWidgetTemplates").mockResolvedValue({ data: [], error: null });
spyOn(actions, "getApprovedLibraryEntries").mockResolvedValue({ data: [], error: null });
const { WidgetLibraryModal } = await import("./widget-library-modal");

const library = (open: boolean) => <WidgetLibraryModal open={open} onOpenChange={() => {}} onAddToCanvas={() => {}} />;
const FAILED = "We couldn't load your widgets.";

afterEach(() => dom.unmount());
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("each opening loads again, and doesn't show how the last one ended", async () => {
  await dom.show(library(false));
  expect(getWidgets).not.toHaveBeenCalled();

  getWidgets.mockResolvedValueOnce({ data: null, error: "no" });
  await dom.show(library(true));
  expect(dom.text()).toContain(FAILED);

  const again = later<Awaited<ReturnType<typeof getWidgets>>>();
  getWidgets.mockReturnValueOnce(again.promise);
  await dom.show(library(false));
  await dom.show(library(true));
  expect(dom.text()).toContain("Loading…");
  expect(dom.text()).not.toContain(FAILED);

  await again.answer({ data: [], error: null });
  expect(dom.text()).toContain("No widgets yet.");
  expect(getWidgets).toHaveBeenCalledTimes(2);
});
