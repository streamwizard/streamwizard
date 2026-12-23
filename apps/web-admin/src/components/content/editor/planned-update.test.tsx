import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act, createRef, type ComponentProps } from "react";
import { toast } from "sonner";
import type { ContentDraft } from "@/lib/cms/draft";
import type { MoveResult } from "@/lib/cms/editor/move";
import { installDom } from "@/lib/test-dom";
import type { PublishDialogs } from "./publish-dialogs";

// The banner and the publish menu of a live post with an update planned.

const dom = await installDom();
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...navigation, useRouter: () => ({ push() {}, refresh() {} }) }));
const { emptyDraft } = await import("@/lib/cms/draft");
const { stubEditorLookups } = await import("@/lib/cms/editor/__fixtures__/editor-lookups");
const schedule = await import("@/actions/cms/schedule");
const publishing = await import("@/actions/cms/publish");
const { DraftOverview } = await import("./draft-overview");
const { PublishControls } = await import("./publish-controls");
const { ScheduleBanner } = await import("./schedule-banner");

const AT = "2027-01-04T09:00:00+00:00";
const PLANNED = { revisionId: "version", publishAt: AT, plannedAt: "2026-12-22T10:00:00+00:00" };
const moved = async () => ({ error: null, lockVersion: 5, url: null });
let called: string[] = [];
let toasts: string[] = [];

beforeAll(() => {
  stubEditorLookups();
  spyOn(toast, "success").mockImplementation((words) => toasts.push(String(words)));
  spyOn(schedule, "movePlannedUpdateAction").mockImplementation(async (_id, _lock, at) => {
    called.push(`move ${at}`);
    return moved();
  });
  spyOn(schedule, "scheduleContentAction").mockImplementation(async () => {
    called.push("schedule");
    return moved();
  });
  spyOn(publishing, "publishContentAction").mockImplementation(async (_id, _lock, minorEdit) => {
    called.push(minorEdit ? "small fix" : "update");
    return moved();
  });
  spyOn(schedule, "unscheduleContentAction").mockImplementation(async () => {
    called.push("cancel");
    return moved();
  });
});
beforeEach(() => {
  called = [];
  toasts = [];
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

type BannerProps = ComponentProps<typeof ScheduleBanner>;
const show = async ({
  planned = PLANNED,
  laterChanges = false,
  notice = null,
  draft = emptyDraft(),
}: Partial<BannerProps> & { draft?: ContentDraft } = {}) => {
  const dialogs = createRef<PublishDialogs>();
  await dom.render(
    <DraftOverview
      type="blog"
      draft={draft}
      images={{}}
      slugUse={null}
      live={null}
      publishedAt={null}
      linkablePosts={[]}
      siteUrl={null}
      onUnfold={() => {}}
      onShowSidebar={() => {}}
    >
      <PublishControls
        dialogs={dialogs}
        contentId="post"
        status="published"
        path="/blog/hello"
        livePath="/blog/hello"
        addressNote={null}
        liveUrl={null}
        publishAt={planned?.publishAt ?? null}
        planned={planned !== null}
        changes={planned ? laterChanges : true}
        move={(action: (lock: number) => Promise<MoveResult>) => action(4)}
        disabled={false}
      />
      <ScheduleBanner
        contentId="post"
        notice={notice}
        checkMs={null}
        live
        planned={planned}
        laterChanges={laterChanges}
        dialogs={dialogs}
        disabled={false}
      />
    </DraftOverview>,
  );
};
const has = (name: string) => [...document.querySelectorAll("button")].some((one) => one.textContent === name);
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));

test("the banner says when the update goes live and links to it", async () => {
  await show();
  expect(dom.text()).toContain("An update goes live");
  expect(document.querySelector(`time[datetime="${AT}"]`)).not.toBeNull();
  expect(document.querySelector('a[href="/content/post/revisions/planned"]')?.textContent).toBe("See the update");
  expect(dom.text()).not.toContain("What you changed after planning it");
  expect(has("Schedule the newest version")).toBe(false);
});

test("later changes aren't in it, unless it is scheduled again", async () => {
  await show({ laterChanges: true });
  expect(dom.text()).toContain("What you changed after planning it isn't in there.");
  await dom.click("Schedule the newest version");
  // The draft is empty, and this puts the draft in the plan: so the checks count.
  expect(dom.text()).toContain("Not ready yet");
});

test("another time leaves the version alone, so the draft doesn't have to pass the checks", async () => {
  await show({ laterChanges: true });
  await dom.click("Change the time");
  expect(dom.text()).toContain("The version you planned goes live at this time instead.");
  await dom.click("Change time");
  await settle();
  expect(called).toEqual([`move ${new Date(AT).toISOString()}`]);
  expect(toasts[0]).toStartWith("Update planned for ");
});

test("cancelling says that the page stays", async () => {
  await show();
  await dom.click("Cancel the update");
  await settle();
  expect(called).toEqual(["cancel"]);
  expect(toasts).toEqual(["Planned update cancelled. The page stays as it is."]);
});

test("an update that is late says so, without an offer to publish the draft instead", async () => {
  await show({ notice: { kind: "late", minutes: 5, retrying: false } });
  expect(dom.text()).toContain("The planned update should have gone live 5 minutes ago.");
  expect(has("Publish now")).toBe(false);
});

test("a failed update says that the page stayed as it was", async () => {
  await show({ planned: null, notice: { kind: "failed", missedAt: AT, reason: "Pick a cover image." } });
  expect(dom.text()).toContain("The planned update didn't go live on");
  expect(dom.text()).toContain("The page stayed as it was. Pick a cover image.");
  expect(dom.text()).not.toContain("draft again");
  expect(has("Schedule again")).toBe(true);
});

describe("Small fix", () => {
  const ready: ContentDraft = {
    ...emptyDraft(),
    title: "Hello",
    slug: "hello",
    excerpt: "What the post is about, in a sentence or two.",
    authorIds: ["author"],
    coverAssetId: "cover",
  };
  const box = () => document.querySelector("[role=dialog] [role=checkbox]") as HTMLButtonElement;
  const tick = () => act(async () => box().click());
  /** The dialog's own "Update", not the one that opens it. */
  const confirm = async () => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")];
    await act(async () => buttons.find((one) => one.textContent === "Update")!.click());
    await settle();
  };

  test("counts for the update it was ticked for, and not for the next one", async () => {
    await show({ planned: null, draft: ready });
    await dom.click("Update");
    await tick();
    await confirm();
    await dom.click("Update");
    expect(box().getAttribute("aria-checked")).toBe("false");
    await confirm();
    expect(called).toEqual(["small fix", "update"]);
  });

  test("is forgotten when the dialog is cancelled", async () => {
    await show({ planned: null, draft: ready });
    await dom.click("Update");
    await tick();
    expect(box().getAttribute("aria-checked")).toBe("true");
    await dom.click("Cancel");
    await dom.click("Update");
    expect(box().getAttribute("aria-checked")).toBe("false");
  });
});
