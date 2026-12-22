import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";
import type { AgentKeyRow } from "@/types/cms";

const dom = await installDom();
const router = { refresh: mock() };
const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => router }));
const KEY = `swcms_0123456789ab_${"s".repeat(43)}`;
const create = mock(async () => ({ error: null, key: KEY }));
const actions = await import("@/actions/cms/agent-keys");
spyOn(actions, "createAgentKeyAction").mockImplementation(create);
const { AgentKeysView } = await import("./agent-keys-view");
const { NewKeyDialog } = await import("./new-key-dialog");

const row: AgentKeyRow = {
  id: "1",
  name: "Claude",
  start: "swcms_0123456789ab",
  owner: "Alex",
  state: "works",
  createdAt: "2026-12-01T12:00:00Z",
  expiresAt: "2027-01-01T12:00:00Z",
  lastUsedAt: null,
};

beforeEach(() => create.mockClear());
afterEach(() => dom.unmount());
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("lists every key with its owner, and turns off only one that isn't off yet", async () => {
  await dom.render(
    <AgentKeysView
      keys={[row, { ...row, id: "2", name: "Old", state: "ended" }, { ...row, id: "3", name: "Left", state: "no admin" }]}
      proposals={[]}
    />,
  );
  const text = dom.text();
  for (const part of ["Claude", "swcms_0123456789ab…", "Alex", "Never", "Ended", "Owner is no admin"]) expect(text).toContain(part);
  const names = [...document.querySelectorAll("tbody button")].map((button) => button.getAttribute("aria-label"));
  expect(names).toEqual(["Turn off Claude", "Turn off Left"]);
});

test("links each proposed change to its post", async () => {
  const proposal = { id: "p", contentId: "post-1", title: "Set up OBS", agent: "Claude", owner: null, createdAt: row.createdAt };
  await dom.render(<AgentKeysView keys={[]} proposals={[proposal]} />);
  const link = document.querySelector('a[href="/content/post-1"]')!;
  expect(link.textContent).toContain("Set up OBS");
  expect(link.textContent).toContain("Claude, an AI agent");
});

test("shows a new key once, with a name", async () => {
  let closed = 0;
  await dom.render(<NewKeyDialog onClose={() => void (closed += 1)} />);
  const make = dom.button("Make key") as HTMLButtonElement;
  expect(make.disabled).toBe(true);
  const name = document.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Claude");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(make.disabled).toBe(false);
  await act(async () => void document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
  expect(create.mock.calls as unknown[]).toEqual([[{ name: "Claude", days: 30 }]]);
  expect(dom.text()).toContain(KEY);
  expect(dom.text()).toContain("This is the only time you see it.");
  await dom.click("Done");
  expect(closed).toBe(1);
});
