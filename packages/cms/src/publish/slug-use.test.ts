import { describe, expect, it } from "bun:test";
import { slugInUse, slugNote, slugProblem, slugUse } from "./slug-use";

const other = (id: string, status: string) => ({ id, title: `Post ${id}`, status });

describe("slugUse", () => {
  it("is free when nobody else has it", () => {
    expect(slugUse("me", null, [])).toBeNull();
    expect(slugUse("me", null, [other("me", "draft")])).toBeNull();
  });

  it("blocks on the post that is live there, or scheduled for it", () => {
    expect(slugUse("me", { id: "a", title: "Setting up alerts" }, [])).toEqual({ title: "Setting up alerts", kind: "taken" });
    expect(slugUse("me", null, [other("b", "draft"), other("c", "scheduled")])).toEqual({ title: "Post c", kind: "taken" });
  });

  it("blocks on a planned update that moves another post there, not on its own", () => {
    const planned = { id: "d", title: "Moves here" };
    expect(slugUse("me", null, [other("d", "published")], null, [planned])).toEqual({ title: "Moves here", kind: "taken" });
    expect(slugUse("d", null, [], null, [planned])).toBeNull();
  });

  it("only mentions another draft", () => {
    expect(slugUse("me", null, [other("me", "draft"), other("b", "draft")])).toEqual({ title: "Post b", kind: "draft" });
  });

  it("names the post that used to live there, unless it is this one", () => {
    const moved = { id: "a", title: "Set up OBS" };
    expect(slugUse("me", null, [other("b", "draft")], moved)).toEqual({ title: "Set up OBS", kind: "moved" });
    expect(slugUse("a", null, [], moved)).toBeNull();
    expect(slugUse("me", null, [other("c", "scheduled")], moved)).toEqual({ title: "Post c", kind: "taken" });
  });

  it("never holds up the post that is live there itself", () => {
    expect(slugUse("me", { id: "me", title: "Mine" }, [other("b", "scheduled")])).toBeNull();
  });
});

describe("slug messages", () => {
  it("names the other post", () => {
    expect(slugInUse("Setting up alerts")).toBe(
      'Already used by "Setting up alerts". You can keep writing, but pick another slug before you publish.',
    );
    expect(slugInUse(" ")).toContain('"Untitled"');
  });

  it("says what publishing does to the other post", () => {
    expect(slugNote({ title: "Set up OBS", kind: "moved" })).toBe(
      '"Set up OBS" used to live here. If you publish, its old links will open this post instead.',
    );
    expect(slugNote({ title: "", kind: "draft" })).toContain('Another post, "Untitled", has this slug too.');
    expect(slugNote({ title: "Set up OBS", kind: "taken" })).toBeNull();
    expect(slugNote(null)).toBeNull();
  });

  it("says what is wrong with a slug", () => {
    expect(slugProblem("set-up-obs")).toBeNull();
    expect(slugProblem(" set-up-obs ")).toBeNull();
    for (const slug of ["hello-", "Hello", "a b", ""]) expect(slugProblem(slug)).toContain("lowercase letters");
    expect(slugProblem("x".repeat(90))).toBe("Shorten the slug: 90 of 80 characters.");
  });
});
