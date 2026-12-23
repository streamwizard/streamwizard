import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

let updates: unknown[] = [];
spyOn(await import("@/actions/users/subscriptions"), "updateSubscriptionAction").mockImplementation(async (_id, update) => {
  updates.push(update);
  return { error: null, warnings: [] };
});
const { EditDialog } = await import("./subscription-dialogs");
const { endOfPickedDay } = await import("@/lib/users/plan-expiry");

const END = new Date(2027, 2, 5, 18, 0).toISOString();
const openEdit = async () => {
  await dom.render(
    <EditDialog
      subscription={{
        id: "sub-1",
        user_id: "u1",
        status: "active",
        current_period_end: END,
        grant_note: null,
        plan: { id: "p1", name: "Pro", product: { id: "cloud_obs", name: "Cloud OBS" } },
      }}
      onUpdated={() => {}}
    />,
  );
  await dom.click("Edit");
};
const type = (selector: string, value: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    // React tracks the value on the element itself, so set it the way a browser does.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  updates = [];
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("changing only the note doesn't send an end date", async () => {
  await openEdit();
  expect(document.querySelector<HTMLInputElement>('input[type="date"]')!.value).toBe("2027-03-05");
  await type('input[placeholder="e.g. 1 month trial"]', "beta");
  await dom.click("Save changes");
  expect(updates).toEqual([{ status: "active", expiresAt: undefined, note: "beta" }]);
});

test("a new day runs until that day is over", async () => {
  await openEdit();
  await type('input[type="date"]', "2027-04-01");
  await dom.click("Save changes");
  expect(updates).toEqual([{ status: "active", expiresAt: endOfPickedDay("2027-04-01"), note: null }]);
});
