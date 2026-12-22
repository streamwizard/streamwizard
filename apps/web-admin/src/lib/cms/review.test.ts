import { describe, expect, it } from "bun:test";
import {
  REVIEW_FILTER_STATES,
  REVIEW_STATES,
  asReviewState,
  countComments,
  nextReviewStates,
  reviewLabel,
  reviewOf,
} from "./review";

describe("asReviewState", () => {
  it("takes the states the column allows", () => {
    for (const state of REVIEW_STATES) expect(asReviewState(state)).toBe(state);
  });

  it("falls back to none for anything else", () => {
    expect(asReviewState("published")).toBe("none");
    expect(asReviewState(null)).toBe("none");
    expect(asReviewState(undefined)).toBe("none");
  });
});

describe("nextReviewStates", () => {
  it("leaves out the state it is already in", () => {
    const approved = { state: "approved", outdated: false } as const;
    expect(nextReviewStates(approved)).not.toContain("approved");
    expect(nextReviewStates(approved)).toHaveLength(REVIEW_STATES.length - 1);
  });

  it("offers it again once it is out of date", () => {
    expect(nextReviewStates({ state: "approved", outdated: true })).toContain("approved");
  });
});

describe("reviewOf", () => {
  const READ_AT = "2026-12-22T10:00:00.5+00:00";
  const LATER = "2026-12-22T10:00:00.612345+00:00";
  const row = { review_state: "approved", reviewed_at: READ_AT, updated_at: READ_AT };
  const label = (value: Parameters<typeof reviewOf>[0]) => reviewLabel(reviewOf(value));

  it("stands while nothing changed since", () => {
    expect(label(row)).toBe("Looks good");
  });

  it("says so when the post was edited after it", () => {
    expect(label({ ...row, updated_at: LATER })).toBe("Looks good, before the last edits");
  });

  it("goes by the last change to the text where the row has it", () => {
    expect(label({ ...row, updated_at: LATER, draft_saved_at: "2026-12-22T09:00:00+00:00" })).toBe("Looks good");
    expect(label({ ...row, updated_at: LATER, draft_saved_at: null })).toBe("Looks good");
    expect(label({ ...row, updated_at: LATER, draft_saved_at: LATER })).toBe("Looks good, before the last edits");
  });

  it("only applies to a post that looks good, read at a known time", () => {
    expect(label({ ...row, updated_at: LATER, review_state: "changes" })).toBe("Changes asked for");
    expect(label({ ...row, updated_at: LATER, review_state: "none", reviewed_at: null })).toBe("Not in review");
    expect(label({ ...row, updated_at: LATER, reviewed_at: null })).toBe("Looks good");
  });
});

describe("countComments", () => {
  const comment = (parentId: string | null, resolvedAt: string | null) => ({ parentId, resolvedAt });

  it("counts threads, not replies", () => {
    expect(
      countComments([comment(null, null), comment("1", null), comment("1", null), comment(null, null)]),
    ).toEqual({ open: 2, resolved: 0 });
  });

  it("keeps resolved threads apart from open ones", () => {
    expect(countComments([comment(null, null), comment(null, "2026-10-22T10:00:00Z")])).toEqual({
      open: 1,
      resolved: 1,
    });
  });

  it("counts nothing when there is nothing", () => {
    expect(countComments([])).toEqual({ open: 0, resolved: 0 });
  });
});

describe("REVIEW_FILTER_STATES", () => {
  it("leaves out the state most posts are in", () => {
    expect(REVIEW_FILTER_STATES).toEqual(["requested", "changes", "approved"]);
  });
});
