import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

let calls: unknown[] = [];
const actions = await import("@/actions/reader-comments/reader-comments");
for (const name of ["moderateReaderCommentAction", "setReaderBlockedAction"] as const) {
  spyOn(actions, name).mockImplementation(async (input: unknown) => {
    calls.push(input);
    return { error: null };
  });
}
const { ReaderCommentsList } = await import("./reader-comments-list");

const comment = {
  id: "c1",
  body: "Hello",
  status: "waiting",
  posted_at: "2026-12-22T10:00:00+00:00",
  user_id: "u1",
  name: "lee",
  content_id: "p1",
  content_type: "blog",
  title: "Set up OBS",
  live_slug: "set-up-obs" as string | null,
  liveUrl: "https://site.example/blog/set-up-obs" as string | null,
  open_reports: 0,
};
const show = (change: Partial<typeof comment> = {}) =>
  dom.render(<ReaderCommentsList comments={[{ ...comment, ...change }]} />);
const buttons = () => [...document.querySelectorAll("button")].map((button) => button.textContent!.trim());
const press = (label: string, inside = "") =>
  act(async () => {
    const button = [...document.querySelectorAll<HTMLElement>(`${inside} button`)].find((one) => one.textContent!.trim() === label);
    if (!button) throw new Error(`no "${label}" button`);
    button.click();
  });

beforeEach(() => {
  calls = [];
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("what an admin can do depends on where the comment stands", async () => {
  await show();
  expect(buttons()).toEqual(["Approve", "Hide", "Delete", "Block"]);
  await show({ status: "visible" });
  expect(buttons()).toEqual(["Hide", "Delete", "Block"]);
  await show({ status: "visible", open_reports: 2 });
  expect(buttons()).toEqual(["Keep it", "Hide", "Delete", "Block"]);
  expect(document.body.textContent).toContain("2 reports");
  await show({ status: "hidden" });
  expect(buttons()).toEqual(["Show it", "Delete", "Block"]);
});

test("approving sends the status on the screen, and when that comment was posted", async () => {
  await show({ posted_at: "2026-12-22T10:00:00.123456+00:00" });
  await press("Approve");
  expect(calls).toEqual([{ id: "c1", action: "approve", expected: "waiting", postedAt: "2026-12-22T10:00:00.123456+00:00" }]);
});

test("deleting and blocking ask first", async () => {
  await show();
  await press("Delete");
  expect(calls).toEqual([]);
  await press("Delete", "[role=alertdialog]");
  expect(calls).toEqual([{ id: "c1", action: "delete", expected: "waiting", postedAt: comment.posted_at }]);
  await press("Block");
  await press("Block", "[role=alertdialog]");
  expect(calls[1]).toEqual({ userId: "u1", blocked: true });
});

test("the text is only text", async () => {
  const body = '<img src=x onerror="alert(1)"> https://spam.example';
  await show({ body });
  expect(document.querySelector("li p")!.textContent).toBe(body);
  expect(document.querySelector("li p")!.children).toHaveLength(0);
});

test("a post whose comments don't show has no link to the site", async () => {
  await show();
  expect(document.querySelector('a[target="_blank"]')!.getAttribute("href")).toBe("https://site.example/blog/set-up-obs#comments");
  await show({ live_slug: null, liveUrl: null });
  expect(document.querySelector('a[target="_blank"]')).toBeNull();
  expect(document.body.textContent).toContain("Comments are off there");
});
