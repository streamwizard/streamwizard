import { afterAll, beforeAll, expect, test } from "bun:test";
import { installDom } from "@/lib/test-dom";

// The page as it is on a wide screen: under the header a box that clips
// sideways, in it the toolbar, and right below that the text. The test DOM
// draws nothing, so every place on the screen is written down here.

let dom: Awaited<ReturnType<typeof installDom>>;
beforeAll(async () => {
  dom = await installDom();
});
afterAll(() => dom.restore());

const TOOLBAR_BOTTOM = 122;

function put(parent: Element, tag: string, x: number, y: number, width: number, height: number): HTMLElement {
  const element = parent.appendChild(document.createElement(tag));
  element.getBoundingClientRect = () => new window.DOMRect(x, y, width, height);
  const sizes = { clientWidth: width, clientHeight: height, offsetWidth: width, offsetHeight: height };
  for (const [name, value] of Object.entries(sizes)) Object.defineProperty(element, name, { value });
  return element;
}

/** The bar of a link that starts this far down the screen. */
async function barFor(linkTop: number) {
  document.body.innerHTML = "";
  for (const [name, value] of Object.entries({ clientWidth: 1440, clientHeight: 900 })) {
    Object.defineProperty(document.documentElement, name, { value, configurable: true });
  }
  const page = put(document.body, "div", 0, 56, 1440, 2600);
  page.style.overflowX = "clip";
  put(page, "div", 24, 81, 1392, TOOLBAR_BOTTOM - 81).setAttribute("data-editor-toolbar", "");
  const link = put(page, "a", 41, linkTop, 60, 17);
  const bar = put(page, "div", 0, 0, 260, 42);
  const { placeBar } = await import("./floating-bar");
  const { y, middlewareData } = await placeBar(link, bar, "bottom-start");
  return { top: y, hidden: middlewareData.hide?.referenceHidden === true };
}

test("a link on the first line has its bar below it, clear of the toolbar", async () => {
  expect(await barFor(147)).toEqual({ top: 147 + 17 + 6, hidden: false });
});

test("a link further down has one too", async () => {
  expect(await barFor(500)).toEqual({ top: 523, hidden: false });
});

test("a link that scrolled under the toolbar, or off the screen, has none", async () => {
  expect((await barFor(90)).hidden).toBe(true);
  expect((await barFor(-300)).hidden).toBe(true);
  expect((await barFor(1200)).hidden).toBe(true);
});
