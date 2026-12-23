import { beforeEach, describe, expect, test } from "bun:test";
import { createBackGuard } from "./back-guard";

/** A tab with these pages. `go` tells the guard, as the browser does, and notes each move the app got to see. */
function tab(pages: string[], start: number) {
  let at = start;
  const seen: string[] = [];
  const asked: (() => void)[] = [];
  const go = (delta: number) => {
    at += delta;
    if (!hides()) seen.push(pages[at] ?? "");
  };
  const hides = createBackGuard({ index: () => at, path: () => pages[at] ?? "", go }, (leave) => asked.push(leave));
  return { go, seen, asked, here: () => pages[at] };
}

const PAGES = ["/dashboard", "/workflows", "/workflows/1", "/vods"];
let t: ReturnType<typeof tab>;
beforeEach(() => {
  t = tab(PAGES, 2);
});

describe("Back with unsaved work", () => {
  test("stays on the page and asks; the app sees nothing move", () => {
    t.go(-1);
    expect(t.here()).toBe("/workflows/1");
    expect(t.seen).toEqual([]);
    expect(t.asked).toHaveLength(1);
  });

  test("leaving goes where Back would have gone, also Forward or two pages back", () => {
    for (const [delta, page] of [[-1, "/workflows"], [-2, "/dashboard"], [1, "/vods"]] as const) {
      const other = tab(PAGES, 2);
      other.go(delta);
      other.asked[0]?.();
      expect(other.here()).toBe(page);
      expect(other.seen).toEqual([page]);
    }
  });

  test("asks again the next time", () => {
    t.go(-1);
    t.go(-1);
    expect(t.asked).toHaveLength(2);
    expect(t.here()).toBe("/workflows/1");
  });

  test("another entry of the same page is no reason to ask", () => {
    const same = tab(["/workflows", "/workflows/1", "/workflows/1"], 2);
    same.go(-1);
    expect(same.asked).toEqual([]);
    expect(same.seen).toEqual(["/workflows/1"]);
    same.go(-1);
    expect(same.asked).toHaveLength(1);
    expect(same.here()).toBe("/workflows/1");
  });
});
