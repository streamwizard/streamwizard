import { afterAll, afterEach, expect, test } from "bun:test";
import { StrictMode, useLayoutEffect } from "react";
import { installDom } from "../../test/dom";

const dom = await installDom();
const { useKeyedState } = await import("./use-keyed-state");
const { DatePickerWithPresets } = await import("@/components/shared/date-picker");

afterEach(() => dom.unmount());
afterAll(() => dom.restore());

test("a change is kept while the key stays, and a new key starts over without showing the old value", async () => {
  const painted: string[] = [];
  function Draft({ id, saved }: { id: string; saved: string }) {
    const [draft, setDraft] = useKeyedState(id, () => saved);
    useLayoutEffect(() => {
      painted.push(`${id}: ${draft}`);
    });
    return <button onClick={() => setDraft("typed")}>edit</button>;
  }
  await dom.show(<Draft id="a" saved="one" />);
  await dom.click("edit");
  await dom.show(<Draft id="a" saved="saved elsewhere" />);
  await dom.show(<Draft id="b" saved="two" />);
  await dom.show(<Draft id="a" saved="one" />);
  expect(painted).toEqual(["a: one", "a: typed", "a: typed", "b: two", "a: one"]);
});

test("the date picker follows the range it is given, and is empty again when that is cleared", async () => {
  const picker = (value?: { from: Date; to: Date }) => (
    <StrictMode>
      <DatePickerWithPresets value={value} onChange={() => {}} />
    </StrictMode>
  );
  await dom.show(picker({ from: new Date(2026, 0, 2), to: new Date(2026, 0, 5) }));
  expect(dom.text()).toBe("Jan 2, 2026 - Jan 5, 2026");
  await dom.show(picker({ from: new Date(2026, 1, 1), to: new Date(2026, 1, 3) }));
  expect(dom.text()).toBe("Feb 1, 2026 - Feb 3, 2026");
  await dom.show(picker());
  expect(dom.text()).toBe("Select Date Range");
});
