import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { Doc } from "@repo/cms";
import { emptyDraft } from "@/lib/cms/draft";
import type { LinkCheck } from "@repo/cms/publish/link-check";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
let answer: () => Promise<{ error: string | null; targets: LinkCheck }>;
let asked: string[][] = [];
spyOn(await import("@/actions/cms/links"), "checkLinksAction").mockImplementation((hrefs) => {
  asked.push(hrefs);
  return answer();
});
const { useLinkCheck } = await import("./use-link-check");

function Probe({ body }: { body: Doc }) {
  return <p>{JSON.stringify(useLinkCheck("blog", { ...emptyDraft(), body }))}</p>;
}
const body = (text: string, ...hrefs: string[]): Doc => ({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text }] },
    ...hrefs.map((href) => ({
      type: "paragraph",
      content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href } }] }],
    })),
  ],
});
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 600))));

beforeEach(() => {
  asked = [];
  answer = async () => ({ error: null, targets: { "/blog/a": { state: "missing", path: "/blog/a" } } });
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("asks when a link is added, not on every other change to the text", async () => {
  await dom.render(<Probe body={body("one")} />);
  await settle();
  expect(asked).toEqual([]);
  await dom.render(<Probe body={body("one", "/blog/a")} />);
  await settle();
  await dom.render(<Probe body={body("one two", "/blog/a")} />);
  await settle();
  expect(asked).toEqual([["/blog/a"]]);
  expect(dom.text()).toContain("missing");
});

test("asks again on coming back to the tab", async () => {
  await dom.render(<Probe body={body("one", "/blog/a")} />);
  await settle();
  await act(async () => void window.dispatchEvent(new Event("focus")));
  expect(asked).toHaveLength(2);
});

test("a call that fails reads as a failed lookup", async () => {
  answer = () => Promise.reject(new Error("offline"));
  await dom.render(<Probe body={body("one", "/blog/a")} />);
  await settle();
  expect(dom.text()).toBe("null");
});
