import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, StrictMode } from "react";
import { SWRConfig } from "swr";
import type { OtherPerson, OthersHere as Here } from "@/lib/cms/presence/others-here";
import { PEOPLE_SLOT } from "@/lib/nav/people-slot";
import { installDom } from "@/lib/test-dom";
import type { CmsMentionOption } from "@/types/cms";

const dom = await installDom();
const sonner = await import("sonner");
const said: unknown[] = [];
const toast = spyOn(sonner, "toast").mockImplementation(((message: unknown) => said.push(message)) as never);

const admins: CmsMentionOption[] = [
  { id: "alex", name: "Alex", avatarUrl: null, problem: null },
  { id: "sam", name: "Sam", avatarUrl: null, problem: "no-discord" },
];
const actions = await import("@/actions/cms/people");
const names = spyOn(actions, "listMentionableAdminsAction");

const channel = await import("@/lib/cms/presence/presence-channel");
let show: ((here: Here) => void) | null = null;
let typed = 0;
spyOn(channel, "openPresence").mockImplementation((_post, tell) => {
  show = tell;
  return { typed: () => typed++, close: () => (show = null) };
});

const { PostPresence } = await import("@/providers/post-presence");
const { useEdits } = await import("@/hooks/use-edits");
const { OthersHere } = await import("./others-here");

function Field({ readOnly }: { readOnly: boolean }) {
  const edit = useEdits<string>(() => {}, readOnly);
  return <button type="button" aria-label="Write" onClick={() => edit("more")} />;
}
const open = (readOnly = false, focused = false) =>
  dom.render(
    <StrictMode>
      <header id={PEOPLE_SLOT} />
      <SWRConfig value={{ provider: () => new Map() }}>
        <PostPresence contentId="post">
          <Field readOnly={readOnly} />
          <main>
            <OthersHere focused={focused} />
          </main>
        </PostPresence>
      </SWRConfig>
    </StrictMode>,
  );
const person = (id: string, editing: boolean): OtherPerson => ({ id, editing });
const hear = (people: OtherPerson[], known = true) =>
  act(async () => {
    show!({ people, known });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeEach(() => {
  said.length = 0;
  typed = 0;
  names.mockClear();
  names.mockImplementation(async () => ({ error: null, admins }));
});
afterEach(dom.unmount);
afterAll(async () => {
  toast.mockRestore();
  mock.restore();
  await dom.restore();
});

test("alone, or without knowing it, it says nothing and asks nothing", async () => {
  await open();
  expect(dom.text()).toBe("");
  await hear([]);
  await hear([], false);
  expect(dom.text()).toBe("");
  expect(names).not.toHaveBeenCalled();
});

test("names the others, whoever is editing first, and lists them all on a click", async () => {
  await open();
  await hear([person("alex", false), person("sam", true)]);
  expect(dom.text()).toContain("Sam is editing");
  await dom.click("Sam is editing. Who else is here");
  expect([...document.querySelectorAll("li")].map((row) => row.textContent)).toEqual(["SSamEditing", "AAlexHas this open"]);
});

test("is in the header, where it moves nothing, and in the bar while focus mode hides that", async () => {
  const has = (part: string) => document.querySelector(part)!.textContent!.includes("Alex has this open");
  await open();
  await hear([person("alex", false)]);
  expect([has("header"), has("main")]).toEqual([true, false]);
  await open(false, true);
  expect([has("header"), has("main")]).toEqual([false, true]);
});

test("says once that someone is editing, also when they stop and go on", async () => {
  await open();
  await hear([person("alex", false)]);
  expect(said).toEqual([]);
  await hear([person("alex", true)]);
  await hear([person("alex", false)]);
  await hear([person("alex", true)]);
  expect(said).toEqual(["Alex is editing this post too."]);
  await hear([]);
  expect(dom.text()).toBe("");
  await hear([person("alex", true)]);
  expect(said).toHaveLength(2);
});

test("waits for the names, and does without when they can't be loaded", async () => {
  let answer: (names: { error: string; admins: [] }) => void = () => {};
  names.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  await open();
  await hear([person("alex", false)]);
  expect(dom.text()).toBe("");
  await act(async () => answer({ error: "Couldn't load the admins.", admins: [] }));
  expect(dom.text()).toContain("An admin has this open");
});

test("without a connection it doesn't guess who is still there", async () => {
  await open();
  await hear([person("alex", true)]);
  await hear([person("alex", true)], false);
  expect(dom.text()).toBe("Can't see who else is here");
});

test("a change someone makes is typing, in a post they can edit", async () => {
  await open();
  await dom.click("Write");
  expect(typed).toBe(1);
  await open(true);
  await dom.click("Write");
  expect(typed).toBe(1);
});
