import { beforeEach, describe, expect, test } from "bun:test";
import { createPublicComments } from "./public-comments";

const PAGE = { open: true, has_more: false, viewer: null, comments: [] };

let time: number;
let lists: number;
let reads: string[];
let reported: string[];
let openIds: string[];
let failing: boolean;

const make = () =>
  createPublicComments({
    now: () => time,
    listOpen: async () => {
      lists++;
      if (failing) throw new Error("down");
      return openIds;
    },
    readPage: async (contentId, page) => {
      reads.push(`${contentId}:${page}`);
      if (failing) throw new Error("down");
      return PAGE;
    },
    report: (_, tag) => void reported.push(tag),
  });

beforeEach(() => {
  time = 0;
  lists = 0;
  reads = [];
  reported = [];
  openIds = ["a"];
  failing = false;
});

describe("many visitors at once", () => {
  test("share one read per post and page, and one list of open posts", async () => {
    const comments = make();
    await Promise.all(Array.from({ length: 200 }, () => comments.read("a", 1)));
    await Promise.all(Array.from({ length: 200 }, (_, n) => comments.isOpen(`post-${n}`)));
    await comments.read("a", 2);
    expect({ lists, reads }).toEqual({ lists: 1, reads: ["a:1", "a:2"] });
  });

  test("get what changed within half a minute, and a closed post within a minute", async () => {
    const comments = make();
    await comments.read("a", 1);
    expect(await comments.isOpen("a")).toBe(true);
    openIds = [];
    time = 30_001;
    await comments.read("a", 1);
    expect(reads).toHaveLength(2);
    time = 60_001;
    expect(await comments.isOpen("a")).toBe(false);
  });
});

describe("a database that doesn't answer", () => {
  test("means no comments, and is asked again after a few seconds, not by everyone", async () => {
    failing = true;
    const comments = make();
    for (let visitor = 0; visitor < 50; visitor++) {
      expect(await comments.isOpen("a")).toBe(false);
      expect(await comments.read("a", 1)).toBeNull();
    }
    expect({ lists, reads: reads.length }).toEqual({ lists: 1, reads: 1 });
    expect(reported).toEqual(["reader-comments.list-open", "reader-comments.read-public"]);
    failing = false;
    time = 5_001;
    expect(await comments.isOpen("a")).toBe(true);
    expect(await comments.read("a", 1)).toEqual(PAGE);
  });
});
