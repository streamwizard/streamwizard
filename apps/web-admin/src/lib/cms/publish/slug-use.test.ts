import { describe, expect, it } from "bun:test";
import { slugInUse, slugProblem, slugUse } from "@/lib/cms/publish/slug-use";

const other = (id: string, status: string) => ({ id, title: `Post ${id}`, status });

describe("slugUse", () => {
  it("is free when nobody else has it", () => {
    expect(slugUse("me", null, [])).toBeNull();
    expect(slugUse("me", null, [other("me", "draft")])).toBeNull();
  });

  it("blocks on the post that is live there, or scheduled for it", () => {
    expect(slugUse("me", { id: "a", title: "Setting up alerts" }, [])).toEqual({ title: "Setting up alerts", blocks: true });
    expect(slugUse("me", null, [other("b", "draft"), other("c", "scheduled")])).toEqual({ title: "Post c", blocks: true });
  });

  it("only mentions another draft", () => {
    expect(slugUse("me", null, [other("me", "draft"), other("b", "draft")])).toEqual({ title: "Post b", blocks: false });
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

  it("says what is wrong with a slug", () => {
    expect(slugProblem("set-up-obs")).toBeNull();
    expect(slugProblem(" set-up-obs ")).toBeNull();
    for (const slug of ["hello-", "Hello", "a b", ""]) expect(slugProblem(slug)).toContain("lowercase letters");
    expect(slugProblem("x".repeat(90))).toBe("90 of 80 characters. Shorten it before you publish.");
  });
});
