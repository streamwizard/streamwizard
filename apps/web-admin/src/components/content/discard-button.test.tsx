import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { toast } from "sonner";
import { takeHandoff } from "@/lib/cms/editor/handoff";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
let went: string[] = [];
const realNavigation = await import("next/navigation");
const router = { refresh: () => {}, push: (path: string) => void went.push(path) };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => router }));

const actions = await import("@/actions/cms/revisions");
const REFUSED = { error: "The post changed since you opened it.", lockVersion: null, keptRevisionId: null, notes: [] };
let answer: Awaited<ReturnType<typeof actions.discardChangesAction>> = REFUSED;
spyOn(actions, "discardChangesAction").mockImplementation(async () => answer);
const errors = spyOn(toast, "error").mockImplementation(() => 1);

let runOut: (() => void) | null = null;
const realSetTimeout = globalThis.setTimeout;
spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
  if (ms !== 10_000) return realSetTimeout(run, ms, ...rest);
  runOut = run;
  return 0;
}) as typeof setTimeout);

const { DiscardButton } = await import("./discard-button");
const dialog = () => document.querySelector("[role=alertdialog]")?.textContent ?? "";
const discard = async () => {
  await dom.render(<DiscardButton contentId="post" lockVersion={3} planned={false} />);
  await dom.click("Discard changes");
  await act(async () => document.querySelector<HTMLButtonElement>("[role=alertdialog] button:last-of-type")!.click());
};

beforeEach(() => {
  went = [];
  runOut = null;
  takeHandoff("post", "discarded");
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  mock.module("next/navigation", () => realNavigation);
  await dom.restore();
});

test("opens the editor, and offers a reload when that never comes", async () => {
  answer = { error: null, lockVersion: 4, keptRevisionId: "kept", notes: [] };
  await discard();
  expect(went).toEqual(["/content/post"]);
  expect(dialog()).toContain("Discarding your changes…");
  await act(async () => runOut!());
  expect(dialog()).toContain("Your changes are discarded");
  expect(dom.button("Reload the page").disabled).toBe(false);
});

test("a refusal is told, and the page can be used again", async () => {
  answer = REFUSED;
  await discard();
  expect([went, dialog(), errors.mock.calls.at(-1)?.[0]]).toEqual([[], "", REFUSED.error]);
});
