import { afterAll, afterEach, expect, test } from "bun:test";
import { act, useEffect, useState } from "react";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { useEditLock } = await import("./use-edit-lock");
const { useEdits } = await import("./use-edits");

afterEach(dom.unmount);
afterAll(dom.restore);

let lock: ReturnType<typeof useEditLock>;
let edit: (text: string) => void;
let text = "";
function Post({ inTrash = false, newer = false }) {
  const current = useEditLock({ inTrash, newer });
  const [value, setValue] = useState("");
  const setText = useEdits(setValue, current.readOnly);
  useEffect(() => {
    lock = current;
    edit = setText;
    text = value;
  });
  return null;
}
const reason = (conflict = false) => lock.lockWith(conflict)?.reason ?? null;

test("a newer format stays until the page is loaded again, the trash until the post is back", async () => {
  await dom.render(<Post inTrash newer />);
  expect([reason(), lock.readOnly]).toEqual(["trash", true]);
  await dom.render(<Post newer />);
  expect(reason()).toBe("newer");
  await dom.render(<Post />);
  expect([reason(), lock.readOnly]).toEqual(["newer", true]);
  await dom.unmount();
  await dom.render(<Post />);
  expect([reason(), lock.readOnly]).toEqual([null, false]);
});

test("what the server answers counts as much as what the page knew", async () => {
  await dom.render(<Post />);
  await act(async () => lock.onLocked("trash"));
  expect([reason(true), lock.readOnly]).toEqual(["trash", true]);
  await act(async () => lock.onLocked(null));
  expect([reason(true), reason(), lock.readOnly]).toEqual(["conflict", null, false]);
  await act(async () => lock.onLocked("newer"));
  expect([reason(true), lock.readOnly]).toEqual(["newer", true]);
});

test("a button from before the lock changes nothing during it, and works again after it", async () => {
  await dom.render(<Post />);
  const before = edit;
  await act(async () => before("one"));
  await dom.render(<Post inTrash />);
  await act(async () => before("two"));
  await act(async () => edit("two"));
  expect(text).toBe("one");
  await dom.render(<Post />);
  await act(async () => before("three"));
  expect([text, edit === before]).toEqual(["three", true]);
});
