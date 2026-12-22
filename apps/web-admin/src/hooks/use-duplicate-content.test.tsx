import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { toast } from "sonner";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

let steps: string[] = [];
let retry: (() => void) | null = null;
const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({
  ...realNavigation,
  useRouter: () => ({ push: (path: string) => void steps.push(path) }),
}));
const actions = await import("@/actions/cms/duplicate");
const duplicateAction = spyOn(actions, "duplicateContentAction").mockImplementation(async ({ id }) => {
  steps.push(`copy ${id}`);
  return { error: null, id: "new" };
});
spyOn(toast, "success").mockImplementation((message) => (steps.push(String(message)), 1));
spyOn(toast, "error").mockImplementation((message, data) => {
  steps.push(String(message));
  retry = (data?.action as { onClick: () => void } | undefined)?.onClick ?? null;
  return 1;
});
const { useDuplicateContent } = await import("./use-duplicate-content");

let saves = true;
function Harness({ editor }: { editor: boolean }) {
  const [, duplicate] = useDuplicateContent("post");
  const flushThen = async <R,>(job: () => Promise<R>) => {
    steps.push("save");
    return saves ? job() : null;
  };
  return <button onClick={() => (editor ? duplicate(flushThen) : duplicate())}>Duplicate</button>;
}

beforeEach(() => {
  steps = [];
  retry = null;
  saves = true;
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("the list copies the saved post and opens the copy", async () => {
  await dom.render(<Harness editor={false} />);
  await dom.click("Duplicate");
  expect(steps).toEqual(["copy post", "Duplicated. This is the copy.", "/content/new"]);
});

test("the editor saves first", async () => {
  await dom.render(<Harness editor />);
  await dom.click("Duplicate");
  expect(steps.slice(0, 2)).toEqual(["save", "copy post"]);
});

test("a failed save makes no copy until the admin says the last save will do", async () => {
  saves = false;
  await dom.render(<Harness editor />);
  await dom.click("Duplicate");
  expect(steps).toEqual(["save", "Couldn't save your last changes, so there's no copy yet."]);
  await act(async () => retry!());
  expect(steps.slice(2)).toEqual(["copy post", "Duplicated. This is the copy.", "/content/new"]);
});

test("a refusal stays on the page", async () => {
  duplicateAction.mockImplementationOnce(async () => ({ error: "It's in the trash.", id: null }));
  await dom.render(<Harness editor={false} />);
  await dom.click("Duplicate");
  expect(steps).toEqual(["It's in the trash."]);
});
