import { afterEach, beforeEach, expect, test } from "bun:test";
import { readRecentPosts, rememberPost } from "@/lib/cms/recent-posts";

const id = (n: number) => `e6790000-0000-4000-8000-00000000000${n}`;
const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
let stored: string | null;

beforeEach(() => {
  stored = null;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => stored, setItem: (_: string, value: string) => void (stored = value) },
  });
});
afterEach(() => {
  if (before) Object.defineProperty(globalThis, "localStorage", before);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

test("keeps the last five, newest first, each one once", () => {
  for (const n of [1, 2, 3, 4, 5, 6, 3]) rememberPost(id(n));
  expect(readRecentPosts()).toEqual([3, 6, 5, 4, 2].map(id));
});

test("starts over when what is stored isn't a list of ids", () => {
  for (const broken of ["{", '"text"', '["../users"]', "[1]", "null"]) {
    stored = broken;
    expect(readRecentPosts()).toEqual([]);
  }
  rememberPost(id(1));
  expect(readRecentPosts()).toEqual([id(1)]);
});
