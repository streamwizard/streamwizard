import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { compareContent } from "@/lib/cms/revisions/compare-content";
import { emptyDraft } from "@/lib/cms/draft";

const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({ push: () => {}, refresh: () => {} }) }));
const { RevisionCompare } = await import("./revision-compare");

const show = (live: boolean, title: string) => {
  const revision = {
    id: "r",
    kind: "publish",
    createdAt: "2026-12-20T10:00:00Z",
    title: "",
    words: 0,
    person: null,
  } as const;
  const diff = compareContent({ ...emptyDraft(), title: "Before" }, { ...emptyDraft(), title });
  return renderToStaticMarkup(
    <RevisionCompare
      contentId="post"
      title={title}
      lockVersion={1}
      live={live}
      revision={revision}
      diff={diff}
      guide={false}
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

test("a draft that is the same as the site has nothing to discard", () => {
  const same = show(true, "Before");
  expect(same).toContain("No changes");
  expect(same).not.toContain("Discard changes");
});
