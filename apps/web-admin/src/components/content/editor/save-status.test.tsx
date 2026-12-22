import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import type { AutosaveStatus } from "@/hooks/use-autosave";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { SaveStatus } = await import("./save-status");

let said: string[] = [];
beforeEach(() => {
  said = [];
});
afterEach(() => dom.unmount());
afterAll(() => dom.restore());

const TROUBLE = "Couldn't save. Your changes are kept on this device.";

/** Goes through these, and keeps what a screen reader would read out: each change to words. */
async function go(...statuses: AutosaveStatus[]) {
  for (const status of statuses) {
    await dom.render(<SaveStatus status={status} conflict={false} />);
    const regions = [...document.querySelectorAll("[role=status], [aria-live]")];
    expect(regions).toHaveLength(1);
    const words = regions[0]!.textContent ?? "";
    if (words !== (said.at(-1) ?? "")) said.push(words);
  }
}

test("an autosave that works is shown, not read out", async () => {
  await go("idle", "saving", "saved", "saving", "saved");
  expect(dom.text()).toBe("Saved");
  expect(said).toEqual([]);
});

test("trouble is read out once, not for every retry", async () => {
  await go("saved", "saving", "retrying", "saving", "retrying", "saving", "error", "saving");
  expect(said).toEqual([TROUBLE]);
});

test("after a save that worked, new trouble is read out again", async () => {
  await go("retrying", "saving", "saved", "saving", "retrying");
  expect(said).toEqual([TROUBLE, "", TROUBLE]);
});

test("a conflict has its own banner", async () => {
  await dom.render(<SaveStatus status="error" conflict />);
  expect(dom.text()).toBe("");
});
