import { describe, expect, test } from "bun:test";
import { previewStatus, previewSync, startPreview, type PreviewEvent, type PreviewSync } from "./preview-sync";

const LATEST = "Showing your latest changes";
const draft = (lockVersion: number): PreviewEvent => ({ type: "shown", shows: { page: "draft", lockVersion } });
const saved = (version: number): PreviewEvent => ({ type: "saved", version });
const [ready, timeout, reload] = [{ type: "ready", live: true }, { type: "timeout" }, { type: "reload" }] as const;
const stopped: PreviewEvent = { type: "shown", shows: { page: "stopped" } };

const after = (state: PreviewSync, ...events: PreviewEvent[]) => events.reduce(previewSync, state);
const loading = after(startPreview(3), { type: "linked", version: 3 });
const open = after(loading, ready, draft(3));
const says = (state: PreviewSync, saving: Parameters<typeof previewStatus>[1] = "saved") =>
  previewStatus(state, saving)?.text ?? null;

/** What the events made the pane do. */
const did = (before: PreviewSync, state: PreviewSync) => ({
  loads: state.loads - before.loads,
  asks: state.asks - before.asks,
  renewals: state.renewals - before.renewals,
});
const nothing = { loads: 0, asks: 0, renewals: 0 };

describe("a page that answers", () => {
  test("gets a new draft in place, and counts as up to date once it says so", () => {
    expect(says(open)).toBe(LATEST);
    const refreshing = after(open, saved(4));
    expect(did(open, refreshing)).toEqual({ ...nothing, asks: 1 });
    expect(says(refreshing)).toBe("Updating…");
    expect(says(after(refreshing, draft(4)))).toBe(LATEST);
  });

  test("isn't up to date on the answer to an earlier save", () => {
    const both = after(open, saved(4), saved(5));
    expect(did(open, both)).toEqual({ ...nothing, asks: 2 });
    expect(says(after(both, draft(4)))).toBe("Updating…");
    expect(says(after(both, draft(4), draft(5)))).toBe(LATEST);
  });

  test("isn't loaded again for a save that comes while it loads", () => {
    const again = after(open, reload);
    const during = after(again, saved(4));
    expect(did(again, during)).toEqual(nothing);
    // It had read the draft before that save, so it gets asked now.
    const older = after(during, ready, draft(3));
    expect(did(again, older)).toEqual({ ...nothing, asks: 1 });
    expect(says(older)).toBe("Updating…");
    expect(says(after(during, ready, draft(4)))).toBe(LATEST);
  });

  test("has nothing to do when a save changed nothing it doesn't have", () => {
    expect(did(open, after(open, saved(3)))).toEqual(nothing);
  });

  test("shows a version this editor never saved", () => {
    expect(says(after(open, draft(5)))).toContain("changed somewhere else");
  });
});

describe("while the editor has something unsaved", () => {
  test("never claims to show it", () => {
    expect(says(open, "saving")).toBe("Updating…");
    expect(says(open, "error")).toBe("Your last changes aren't saved, so they're not in here yet.");
  });
});

describe("a refresh that fails", () => {
  const failed = after(open, saved(4), timeout);

  test("loads the page again", () => {
    expect(did(after(open, saved(4)), failed)).toEqual({ ...nothing, loads: 1 });
    expect(says(after(failed, ready, draft(4)))).toBe(LATEST);
  });

  test("ends in a way out, not in a claim or a loop, when that fails too", () => {
    const status = previewStatus(after(failed, timeout), "saved");
    expect(status).toEqual({ text: "This may not show your latest changes.", problem: true, canRetry: true });

    const stillOld = after(failed, ready, draft(3));
    expect(did(failed, stillOld)).toEqual(nothing);
    expect(previewStatus(stillOld, "saved")).toEqual(status);
    expect(did(stillOld, after(stillOld, draft(3)))).toEqual(nothing);
  });

  test("starts over at the next save, or when asked", () => {
    const lost = after(failed, timeout);
    expect(did(lost, after(lost, saved(5)))).toEqual({ ...nothing, loads: 1 });
    expect(did(lost, after(lost, reload))).toEqual({ ...nothing, loads: 1 });
    expect(says(after(lost, reload, ready, draft(4)))).toBe(LATEST);
  });

  test("is over when the page loaded itself again", () => {
    expect(says(after(open, saved(4), ready))).toBe("Updating…");
    expect(says(after(open, saved(4), ready, draft(4)))).toBe(LATEST);
  });
});

describe("a site that never answers", () => {
  test("loads again after every save, and says nothing about the version", () => {
    const next = after(loading, saved(4));
    expect(did(loading, next)).toEqual({ ...nothing, loads: 1 });
    const waited = after(next, timeout);
    expect(did(waited, after(waited, saved(5)))).toEqual({ ...nothing, loads: 1 });
    for (const state of [loading, next, waited]) expect(says(state)).toBeNull();
  });
});

describe("the live version", () => {
  const live: PreviewEvent = { type: "shown", shows: { page: "live" } };
  const toLive = after(open, { type: "view", view: "live" });
  const onLive = after(toLive, ready, live);

  test("loads its own page, and never passes for the draft", () => {
    expect(did(open, toLive)).toEqual({ ...nothing, loads: 1 });
    expect(says(toLive)).toBe("Loading…");
    expect(says(onLive)).toBe("Showing what's on the site now, without your changes");
  });

  test("stays as it is when the draft is saved, which the draft then shows", () => {
    const onward = after(onLive, saved(4));
    expect(did(onLive, onward)).toEqual(nothing);
    const back = after(onward, { type: "view", view: "page" }, ready, draft(3));
    expect(did(onward, back)).toEqual({ ...nothing, loads: 1, asks: 1 });
    expect(says(back)).toBe("Updating…");
  });

  test("isn't mixed up with a late answer from the other page", () => {
    expect(says(after(toLive, draft(3)))).toBe("Loading…");
    expect(says(after(onLive, { type: "view", view: "page" }, live))).toBe("Updating…");
  });

  test("says so when it doesn't come", () => {
    const status = previewStatus(after(toLive, timeout), "saved");
    expect(status).toEqual({ text: "Couldn't show the live version.", problem: true, canRetry: true });
  });

  test("keeps the page that's open when the same one is picked again", () => {
    expect(after(onLive, { type: "view", view: "live" })).toBe(onLive);
  });
});

describe("a link that stopped working", () => {
  test("is replaced once, when it worked before", () => {
    const renewing = after(open, saved(4), stopped);
    expect(did(after(open, saved(4)), renewing)).toEqual({ ...nothing, renewals: 1 });
    expect(did(renewing, after(renewing, stopped))).toEqual(nothing);
    expect(says(renewing)).toBe("Updating…");
    expect(says(after(renewing, { type: "linked", version: 4 }, ready, draft(4)))).toBe(LATEST);
  });

  test("isn't replaced by itself when it never worked, only when asked", () => {
    const refused = after(loading, ready, stopped);
    expect(did(loading, refused)).toEqual(nothing);
    expect(previewStatus(refused, "saved")).toMatchObject({ problem: true, canRetry: true });
    expect(did(refused, after(refused, reload))).toEqual({ ...nothing, renewals: 1 });
  });

  test("is replaced when it can't be extended", () => {
    expect(did(open, after(open, { type: "ended" }))).toEqual({ ...nothing, renewals: 1 });
  });
});
