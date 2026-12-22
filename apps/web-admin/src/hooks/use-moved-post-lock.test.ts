import { describe, expect, it } from "bun:test";
import { lockAfterRefresh } from "@/hooks/use-moved-post-lock";

const held = { status: "scheduled", lockVersion: 4 };

describe("lockAfterRefresh", () => {
  it("follows the scheduler when it publishes the post or gives up on it", () => {
    expect(lockAfterRefresh(held, { status: "draft", lockVersion: 5 })).toBe(5);
    expect(lockAfterRefresh(held, { status: "published", lockVersion: 5 })).toBe(5);
  });

  it("keeps someone else's edit a conflict", () => {
    expect(lockAfterRefresh(held, { status: "scheduled", lockVersion: 5 })).toBe(4);
    expect(lockAfterRefresh(held, { status: "draft", lockVersion: 6 })).toBe(4);
    // Published here, and saved by someone else before the page came back.
    expect(lockAfterRefresh({ status: "draft", lockVersion: 4 }, { status: "published", lockVersion: 5 })).toBe(4);
  });

  it("ignores a page that is older than the editor's own last save", () => {
    expect(lockAfterRefresh({ status: "scheduled", lockVersion: 6 }, { status: "draft", lockVersion: 5 })).toBe(6);
  });
});
