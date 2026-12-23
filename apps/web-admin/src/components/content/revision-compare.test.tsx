import { expect, mock, test } from "bun:test";
import { editLock, type EditLock } from "@repo/cms/edit-lock";
import { renderToStaticMarkup } from "react-dom/server";
import { compareContent } from "@/lib/cms/revisions/compare-content";
import { emptyDraft, type ContentDraft } from "@/lib/cms/draft";

const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({ push: () => {}, refresh: () => {} }) }));
const { RevisionCompare } = await import("./revision-compare");

const image = { url: "https://cdn.test/a.png", alt: "", decorative: false, mimeType: "image/png" };
const section = (id: string, title: string) => ({ id, title, anchor: id, body: emptyDraft().body });

/** The names of the buttons that bring something back. */
const offers = (before: Partial<ContentDraft>, after: Partial<ContentDraft>, images = {}) => {
  const html = compare(true, { ...emptyDraft(), ...before }, { ...emptyDraft(), ...after }, { images });
  return [...html.matchAll(/aria-label="Bring this back: ([^"]*)"/g)].map((match) =>
    match[1]!.replaceAll("&quot;", '"'),
  );
};
const show = (live: boolean, title: string) =>
  compare(live, { ...emptyDraft(), title: "Before" }, { ...emptyDraft(), title });

const compare = (
  live: boolean,
  before: ContentDraft,
  after: ContentDraft,
  { images = {}, goesLiveAt = null as string | null, lock = null as EditLock | null, planned = false } = {},
) => {
  const revision = {
    id: "r",
    kind: "publish",
    createdAt: "2026-12-20T10:00:00Z",
    title: "",
    words: 0,
    person: null,
    agent: null,
  } as const;
  const diff = compareContent(before, after);
  return renderToStaticMarkup(
    <RevisionCompare
      contentId="post"
      title={after.title}
      lockVersion={1}
      lock={lock}
      live={live}
      planned={planned}
      hasPlanned={planned}
      goesLiveAt={goesLiveAt}
      version={{ draft: before, images }}
      revision={revision}
      diff={diff}
      guide
      draftPerson={undefined}
      names={{}}
      images={{}}
    />,
  );
};

test("next to the site the changes can be discarded, next to an old version it can be restored", () => {
  const [site, old] = [show(true, "After"), show(false, "After")];
  expect([site.includes("Discard changes"), site.includes("Restore")]).toEqual([true, false]);
  expect([old.includes("Discard changes"), old.includes("Restore")]).toEqual([false, true]);
  expect(site).toContain("On the site");
});

test.each([
  ["trash", "This post is in the trash.", editLock({ inTrash: true, newer: false, conflict: false })],
  ["newer", "newer version of the editor", editLock({ inTrash: false, newer: true, conflict: false })],
])("a post that can't be edited (%s) can be compared, and nothing can be put back", (_reason, why, lock) => {
  for (const live of [true, false]) {
    const page = compare(live, { ...emptyDraft(), title: "Before" }, { ...emptyDraft(), title: "After" }, { lock });
    expect(page).toContain(why);
    expect(page).toContain("After");
    for (const button of ["Discard changes", "Bring this back", "Restore this version"]) expect(page).not.toContain(button);
    // The one that is left takes the post out of the trash.
    expect(page.split("Restore</button>").length - 1).toBe(lock?.reason === "trash" ? 1 : 0);
  }
});

test("a draft that is the same as the site has nothing to discard", () => {
  const same = show(true, "Before");
  expect(same).toContain("No changes");
  expect(same).not.toContain("Discard changes");
});

test("each changed field, setting, text and section can be brought back by name", () => {
  const text = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Old" }] }] } as const;
  const before = {
    title: "Before",
    noindex: true,
    body: structuredClone(text) as never,
    sections: [section("a", "One"), section("b", "Two")],
  };
  const after = { sections: [section("a", "Renamed"), section("c", "New one")] };
  expect(offers(before, after)).toEqual([
    "Title",
    "Hide from search engines",
    "Intro",
    'Section "One"',
    'Section "Two"',
  ]);
});

test("a picture that was deleted can't be brought back, no picture can", () => {
  expect(offers({ coverAssetId: "x" }, {}, { x: image })).toEqual(["Cover image"]);
  expect(offers({ coverAssetId: "x" }, {})).toEqual([]);
  expect(offers({}, { coverAssetId: "x" })).toEqual(["Cover image"]);
});

test("a scheduled post says when what you bring back goes live", () => {
  const [before, after] = [emptyDraft(), { ...emptyDraft(), title: "After" }];
  const said = (goesLiveAt: string | null) =>
    compare(false, before, after, { goesLiveAt }).includes("what you bring back goes live on");
  expect([said("2026-12-30T10:00:00Z"), said(null)]).toEqual([true, false]);
});

test("a planned update is next to the site, and nothing there goes into the draft", () => {
  const page = compare(
    true,
    { ...emptyDraft(), title: "Before" },
    { ...emptyDraft(), title: "After" },
    { planned: true, goesLiveAt: "2026-12-24T09:00:00Z" },
  );
  expect(page).toContain("What the planned update changes");
  expect(page).toContain('dateTime="2026-12-24T09:00:00Z"');
  expect(page).not.toContain("Discard changes");
  expect(page).not.toContain("Bring this back");
  expect(page).not.toContain("what you bring back goes live on");
});
