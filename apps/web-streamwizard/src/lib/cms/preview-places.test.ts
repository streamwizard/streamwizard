import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { PostPlace } from "@repo/schemas/cms-preview-messages";
import { connectPlaces } from "./preview-places";

// Stand-ins for the page: blocks one screen apart. Real clicks and scrolling
// are in web-admin's browser tests.

const SCREEN = 800;
const block = (index: number, start: string): PostPlace => ({ kind: "block", path: [index], node: "paragraph", start });
const FIRST = block(0, "Open OBS and add a source.");
const SECOND = block(1, "Paste the link from your dashboard.");
const THIRD = block(2, "Press the button that goes live.");

let now = 0;
let selected = false;
beforeEach(() => {
  now = 10_000;
  selected = false;
});

function element(place: PostPlace, page: { scrollY: number }, top: number, height = 40) {
  const attributes = new Map([["data-place", JSON.stringify(place)]]);
  const self = {
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    removeAttribute: (name: string) => void attributes.delete(name),
    getBoundingClientRect: () => ({ top: top - page.scrollY, bottom: top - page.scrollY + height, height }),
    marked: () => attributes.has("data-place-current"),
    closest: (selector: string): unknown => (selector === "[data-place]" ? self : null),
  };
  return self;
}

function openPage(...places: PostPlace[]) {
  const document = Object.assign(new EventTarget(), {
    getSelection: () => ({ isCollapsed: !selected }),
    querySelectorAll: (selector: string) =>
      selector === "[data-place]" ? page.blocks : page.blocks.filter((one) => one.marked()),
  });
  const page = {
    ...{ document, innerHeight: SCREEN, scrollY: 0, performance: { now: () => now } },
    scrollTo: mock((to: ScrollToOptions) => void (page.scrollY = to.top!)),
    blocks: [] as ReturnType<typeof element>[],
  };
  const draw = (...next: PostPlace[]) => {
    page.blocks = next.map((place, index) => element(place, page, 100 + index * SCREEN));
  };
  draw(...places);
  const pick = mock();
  const { point, stop } = connectPlaces(page as never, pick);
  const click = (target: unknown, over: object = {}) => {
    const event = Object.assign(new Event("click", { cancelable: true }), { detail: 1, ...over });
    Object.defineProperty(event, "target", { value: target });
    document.dispatchEvent(event);
    return event;
  };
  /** Which blocks are marked, and how often the page scrolled to one. */
  const state = () => ({
    marked: page.blocks.flatMap((one, index) => (one.marked() ? [index] : [])),
    scrolls: page.scrollTo.mock.calls.length,
  });
  return { page, draw, pick, point, stop, click, state, scroll: () => document.dispatchEvent(new Event("wheel")) };
}

describe("a click in the preview", () => {
  const inside = (parent: unknown, tag: string) => ({
    closest: (selector: string) => (selector === "[data-place]" ? parent : selector.split(", ").includes(tag) ? {} : null),
  });

  it("hands over the place of the block, and leaves its link closed", () => {
    const { page, point, click, pick } = openPage(FIRST, SECOND);
    point(null);
    expect(click(page.blocks[0]).defaultPrevented).toBe(false);
    expect(click(inside(page.blocks[1], "a")).defaultPrevented).toBe(true);
    expect(click(inside(page.blocks[1], "button")).defaultPrevented).toBe(false);
    expect(pick.mock.calls).toEqual([[FIRST], [SECOND], [SECOND]]);
  });

  it("beside the text of a list item goes to that text", () => {
    const { page, point, click, pick } = openPage(FIRST);
    point(null);
    const item = { querySelector: () => page.blocks[0] };
    click({ closest: (selector: string) => (selector.startsWith("li,") ? item : null) });
    expect(pick.mock.calls).toEqual([[FIRST]]);
  });

  it.each([
    ["with a key held", { ctrlKey: true }],
    ["with Command held", { metaKey: true }],
    ["by pressing Enter", { detail: 0 }],
  ])("on a link opens it %s", (_how, over) => {
    const { page, point, click, pick } = openPage(FIRST);
    point(null);
    expect(click(inside(page.blocks[0], "a"), over).defaultPrevented).toBe(false);
    expect(pick).not.toHaveBeenCalled();
  });

  it("does nothing new outside the text, after selecting some, or in an editor that never said where its cursor is", () => {
    const { page, point, click, pick, stop } = openPage(FIRST);
    expect(click(inside(page.blocks[0], "a")).defaultPrevented).toBe(false);
    point(null);
    expect(click({ closest: () => null }).defaultPrevented).toBe(false);
    selected = true;
    click(page.blocks[0]);
    selected = false;
    stop();
    click(page.blocks[0]);
    expect(pick).not.toHaveBeenCalled();
  });
});

describe("the cursor in the editor", () => {
  it("marks its block, and scrolls there only when that is off screen", () => {
    const { point, state } = openPage(FIRST, SECOND, THIRD);
    point(null);
    point(FIRST);
    expect(state()).toEqual({ marked: [0], scrolls: 0 });
    point(THIRD);
    expect(state()).toEqual({ marked: [2], scrolls: 1 });
    point(null);
    expect(state().marked).toEqual([]);
  });

  it("comes to the middle of the screen at once, without moving the page around it", () => {
    const { page, point } = openPage(FIRST, SECOND, THIRD);
    point(null);
    point(SECOND);
    point(THIRD);
    // The middle of a block of 40 in the middle of the screen.
    const middle = (index: number) => 100 + index * SCREEN + 20 - SCREEN / 2;
    expect(page.scrollTo.mock.calls).toEqual([
      [{ top: middle(1), behavior: "instant" }],
      [{ top: middle(2), behavior: "instant" }],
    ]);
  });

  it("only marks for someone who is scrolling the preview, or just clicked in it", () => {
    const { page, point, state, scroll } = openPage(FIRST, SECOND, THIRD);
    point(null);
    scroll();
    now += 900;
    point(THIRD);
    expect(state()).toEqual({ marked: [2], scrolls: 0 });
    // Typing on in that block, save after save, doesn't scroll back to it either.
    now += 60_000;
    point(THIRD);
    expect(state().scrolls).toBe(0);
    point(SECOND);
    expect(page.scrollTo).toHaveBeenCalledTimes(1);
  });

  it("shows a new paragraph once a save brings it, unless someone scrolled on by then", () => {
    for (const scrolledOn of [false, true]) {
      const { draw, point, state, scroll } = openPage(FIRST);
      point(null);
      point(block(1, ""));
      expect(state().marked).toEqual([]);
      now += 2000;
      if (scrolledOn) scroll();
      now += 2000;
      draw(FIRST, SECOND);
      point(SECOND);
      expect(state()).toEqual({ marked: [1], scrolls: scrolledOn ? 0 : 1 });
    }
  });

  it("marks nothing when its block isn't on the page", () => {
    const { point, state } = openPage(FIRST, SECOND);
    point(null);
    point(SECOND);
    point(block(1, "Something else is written here now."));
    expect(state().marked).toEqual([]);
  });

  it("leaves a page that loaded again where it was", () => {
    const { page, point, state } = openPage(FIRST, SECOND, THIRD);
    page.scrollY = 2 * SCREEN;
    point(FIRST);
    expect(state()).toEqual({ marked: [0], scrolls: 0 });
  });
});
