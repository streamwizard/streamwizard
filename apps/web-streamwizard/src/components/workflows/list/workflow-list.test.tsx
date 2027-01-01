import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { ListedWorkflow } from "@/lib/workflows/table";

// The switch of a row in "My workflows": it shows what the server says, also
// when that changes while the list is open.

// React and Radix look for a DOM when they are first imported.
const window = new Window({ url: "http://localhost/" });
const scope = globalThis as unknown as Record<string, unknown>;
const GLOBALS = ["window", "document", "navigator", "Node", "Element", "HTMLElement", "DocumentFragment", "MutationObserver", "ResizeObserver", "CustomEvent", "Event", "getComputedStyle"] as const;
const before = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(scope, name)] as const);
for (const name of GLOBALS) Object.defineProperty(scope, name, { value: name === "window" ? window : window[name], configurable: true, writable: true });
scope.IS_REACT_ACT_ENVIRONMENT = true;

// Spread the real exports: bun shares module mocks across test files.
const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({ push: () => {} }) }));
const setEnabled = spyOn(await import("@/actions/workflows/manage"), "setWorkflowEnabled");
const toastError = spyOn((await import("sonner")).toast, "error").mockReturnValue(1);
const { createRoot } = await import("react-dom/client");
const { WorkflowList } = await import("./workflow-list");

let root: ReturnType<typeof createRoot> | null = null;

async function show(changes: Partial<ListedWorkflow>) {
  const workflow: ListedWorkflow = {
    id: "w1",
    name: "Raid thanks",
    enabled: true,
    isReadyMade: false,
    offByPlan: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    triggerType: "twitch.raid",
    triggerConfig: {},
    lastRun: null,
    command: null,
    ...changes,
  };
  await act(async () => {
    root ??= createRoot(document.body.appendChild(document.createElement("div")));
    root.render(<WorkflowList workflows={[workflow]} sharing={{}} />);
  });
}
const button = () => document.querySelector<HTMLButtonElement>('[role="switch"]')!;
const isOn = () => button().getAttribute("aria-checked") === "true";

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});
afterAll(async () => {
  mock.restore();
  for (const [name, descriptor] of before) {
    if (descriptor) Object.defineProperty(scope, name, descriptor);
    else delete scope[name];
  }
  delete scope.IS_REACT_ACT_ENVIRONMENT;
  await window.happyDOM.close();
});

test("a workflow that was switched off elsewhere shows as off once the list has fresh data", async () => {
  await show({ enabled: true });
  expect(isOn()).toBe(true);
  await show({ enabled: false, offByPlan: true });
  expect(isOn()).toBe(false);
  expect(document.body.textContent).toContain("Your plan allows fewer workflows now.");
});

test("a press shows at once, and goes back when the server refuses it", async () => {
  let refuse = () => {};
  setEnabled.mockImplementation(() => new Promise((resolve) => (refuse = () => resolve({ success: false, error: "Save this workflow first." }))));
  await show({ enabled: false });
  await act(async () => button().click());
  expect(isOn()).toBe(true);
  await act(async () => refuse());
  expect(isOn()).toBe(false);
  expect(toastError).toHaveBeenCalledWith("Save this workflow first.");
});
