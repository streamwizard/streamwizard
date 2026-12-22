import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, useState } from "react";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

let calls: unknown[] = [];
let error: string | null = null;
const actions = await import("@/actions/reader-comments/reader-comments");
spyOn(actions, "setReaderCommentsOpenAction").mockImplementation(async (input: unknown) => {
  calls.push(input);
  return { error };
});
const { ReaderCommentsSwitch } = await import("./reader-comments-switch");
const toggle = () => document.querySelector<HTMLButtonElement>("[role=switch]")!;
function Editor({ initial, tab }: { initial: boolean | null; tab: "details" | "seo" }) {
  const [open, setOpen] = useState(initial);
  return tab === "details" && <ReaderCommentsSwitch contentId="p1" open={open} onChange={setOpen} />;
}
const show = (initial: boolean | null, tab: "details" | "seo" = "details") =>
  dom.render(<Editor initial={initial} tab={tab} />);

beforeEach(() => {
  calls = [];
  error = null;
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("saves on its own", async () => {
  await show(false);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  await act(async () => toggle().click());
  expect(calls).toEqual([{ contentId: "p1", open: true }]);
  expect(toggle().getAttribute("aria-checked")).toBe("true");
});

test("still shows it after a look at another tab, also when they left before it was saved", async () => {
  await show(false);
  await act(async () => toggle().click());
  await show(false, "seo");
  await show(false);
  expect(toggle().getAttribute("aria-checked")).toBe("true");

  await act(async () => {
    toggle().click();
    await show(false, "seo");
  });
  await show(false);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
});

test("stays as it was when that failed", async () => {
  error = "Couldn't save that.";
  await show(true);
  await act(async () => toggle().click());
  expect(calls).toEqual([{ contentId: "p1", open: false }]);
  expect(toggle().getAttribute("aria-checked")).toBe("true");
});

test("does nothing while it doesn't know", async () => {
  await show(null);
  expect(toggle().disabled).toBe(true);
  expect(document.body.textContent).toContain("Reload the page.");
});
