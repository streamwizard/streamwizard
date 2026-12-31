import { afterAll, afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";
import type { StepRunEntry } from "@/lib/workflows/step-runs";

// What the builder's windows, notes and lists forget when they turn to
// something else, and what they keep.

// React and Radix look for a DOM when they are first imported.
const window = new Window({ url: "http://localhost/" });
const scope = globalThis as unknown as Record<string, unknown>;
const GLOBALS = ["window", "document", "navigator", "localStorage", "Node", "Element", "HTMLElement", "HTMLInputElement", "DocumentFragment", "MutationObserver", "ResizeObserver", "CustomEvent", "Event", "NodeFilter", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"] as const;
const before = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(scope, name)] as const);
for (const name of GLOBALS) Object.defineProperty(scope, name, { value: name === "window" ? window : window[name], configurable: true, writable: true });
scope.IS_REACT_ACT_ENVIRONMENT = true;

const getStepRuns = spyOn(await import("@/actions/workflows/step-runs"), "getStepRuns");
const findTwitchChannels = spyOn(await import("@/actions/workflows/twitch-lookup"), "findTwitchChannels");
const { createRoot, hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { useWorkflowBuilderStore } = await import("@/stores/workflow-builder-store");
const { useLoad } = await import("@/hooks/workflows/use-load");
const { StepOutcomeBubble } = await import("./canvas/step-outcome");
const { TwitchLookupHint } = await import("./settings/twitch-lookup-hint");
const { StepDetailsDialog } = await import("./step-details/step-details-dialog");
const { StepRunsList } = await import("./step-details/step-runs-list");
const { StepsPanel } = await import("./steps-panel");

let root: ReturnType<typeof createRoot> | null = null;
const show = (node: ReactNode) =>
  act(async () => {
    root ??= createRoot(document.body.appendChild(document.createElement("div")));
    root.render(node);
  });
const text = () => document.body.textContent ?? "";
/** Goes on once this is true, however slow the machine is. */
async function until(done: () => boolean) {
  for (let tries = 0; tries < 400 && !done(); tries++) await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  if (!done()) throw new Error(`still waiting, showing: ${text()}`);
}
/** A promise a test answers when it wants to. */
function later<T>() {
  let answer: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => (answer = resolve));
  return { promise, answer: (value: T) => act(async () => answer(value)) };
}

const run = (runId: string, message: string): StepRunEntry => ({
  runId,
  isTest: true,
  startedAt: "2026-01-01T00:00:00.000Z",
  status: "succeeded",
  lines: [{ outcome: "ok", message, at: `2026-01-01T00:00:00.000Z-${runId}`, values: [] }],
});

beforeEach(() => {
  getStepRuns.mockReset();
  findTwitchChannels.mockReset();
  localStorage.clear();
});
afterEach(async () => {
  jest.useRealTimers();
  await act(async () => root?.unmount());
  root = null;
  // Radix gives focus back a tick after a window closes.
  await new Promise((resolve) => setTimeout(resolve, 0));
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

/** The builder with two steps: their ids. */
function twoSteps() {
  const one = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "flow.wait", { seconds: 5 });
  const two = insertStep(one.definition, { from: one.nodeId, kind: "next" }, "flow.wait", { seconds: 6 });
  useWorkflowBuilderStore.getState().load("Raid thanks", two.definition);
  return { first: one.nodeId, second: two.nodeId };
}
const openDetails = (nodeId: string | null) => act(async () => useWorkflowBuilderStore.getState().openDetails(nodeId));
const loadingRuns = () => document.querySelector('[aria-label="Loading runs"]') !== null;

test("the details of another step never show the runs of the one before", async () => {
  const { first, second } = twoSteps();
  const slow = later<{ runs: StepRunEntry[]; error: null }>();
  getStepRuns.mockResolvedValueOnce({ runs: [run("r1", "First step ran")], error: null }).mockReturnValueOnce(slow.promise);
  await show(<StepDetailsDialog workflowId="w1" />);
  await openDetails(first);
  await until(() => text().includes("First step ran"));

  await openDetails(second);
  expect(text()).not.toContain("First step ran");
  expect(loadingRuns()).toBe(true);
  await until(() => getStepRuns.mock.calls.length === 2);
  await slow.answer({ runs: [run("r2", "Second step ran")], error: null });
  expect(text()).toContain("Second step ran");
  expect(getStepRuns.mock.calls).toEqual([["w1", first], ["w1", second]]);
});

test("runs that arrive after the window turned to another step are dropped", async () => {
  const { first, second } = twoSteps();
  const slow = later<{ runs: StepRunEntry[]; error: null }>();
  getStepRuns.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ runs: [run("r2", "Second step ran")], error: null });
  await show(<StepDetailsDialog workflowId="w1" />);
  await openDetails(first);
  await until(() => getStepRuns.mock.calls.length === 1);
  await openDetails(second);
  await until(() => text().includes("Second step ran"));
  await slow.answer({ runs: [run("r1", "First step ran")], error: null });
  expect(text()).toContain("Second step ran");
  expect(text()).not.toContain("First step ran");
});

test("the details window starts empty when the same step is opened again", async () => {
  const { first } = twoSteps();
  getStepRuns.mockResolvedValueOnce({ runs: [], error: "That didn't load." });
  await show(<StepDetailsDialog workflowId="w1" />);
  await openDetails(first);
  await until(() => text().includes("That didn't load."));
  await openDetails(null);

  getStepRuns.mockReturnValueOnce(new Promise(() => {}));
  await openDetails(first);
  expect(text()).not.toContain("That didn't load.");
  expect(loadingRuns()).toBe(true);
  await until(() => getStepRuns.mock.calls.length === 2);
});

test("a run message keeps the runs on screen while they load again", async () => {
  const { first } = twoSteps();
  getStepRuns.mockResolvedValueOnce({ runs: [run("r1", "Ran once")], error: null }).mockResolvedValueOnce({ runs: [run("r2", "Ran again"), run("r1", "Ran once")], error: null });
  await show(<StepDetailsDialog workflowId="w1" />);
  await openDetails(first);
  await until(() => text().includes("Ran once"));
  await act(async () => useWorkflowBuilderStore.getState().bumpRunTick());
  expect(text()).toContain("Ran once");
  await until(() => text().includes("Ran again"));
  expect(getStepRuns).toHaveBeenCalledTimes(2);
});

test("a new run opens by itself, and what the streamer opened or closed stays that way", async () => {
  const rows = () => [...document.querySelectorAll("button")].map((row) => row.getAttribute("aria-expanded") === "true");
  const press = (index: number) => act(async () => document.querySelectorAll("button")[index]?.click());
  await show(<StepRunsList runs={[run("b", "B"), run("a", "A")]} />);
  expect(rows()).toEqual([true, false]);
  await press(1);
  await show(<StepRunsList runs={[run("c", "C"), run("b", "B"), run("a", "A")]} />);
  expect(rows()).toEqual([true, true, true]);
  await press(0);
  await show(<StepRunsList runs={[run("c", "C"), run("b", "B"), run("a", "A")]} />);
  expect(rows()).toEqual([false, true, true]);
});

test("the first run of a step that had none opens by itself", async () => {
  await show(<StepRunsList runs={[]} />);
  await show(<StepRunsList runs={[run("a", "It ran")]} />);
  expect(text()).toContain("It ran");
});

test("a note hides after a while, and a new outcome shows it again for as long", async () => {
  jest.useFakeTimers();
  const note = (at: number, message: string) => <StepOutcomeBubble entry={{ outcome: "failed", message, at }} besideRemove={false} onOpen={() => {}} />;
  const wait = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));
  await show(note(1, "Didn't work"));
  await wait(9_999);
  expect(text()).toContain("Didn't work");
  await wait(1);
  expect(text()).toBe("");
  // The same outcome drawn again stays hidden.
  await show(note(1, "Didn't work"));
  expect(text()).toBe("");
  await show(note(2, "Failed again"));
  expect(text()).toContain("Failed again");
  await wait(9_999);
  // A newer one starts its own time.
  await show(note(3, "And again"));
  await wait(9_999);
  expect(text()).toContain("And again");
  await wait(1);
  expect(text()).toBe("");
});

const OPEN_KEY = "sw.workflows.step-list-open";
const providers = () => [...document.querySelectorAll<HTMLButtonElement>("h3 button")];
const openProviders = () => providers().map((button) => button.getAttribute("aria-expanded") === "true");
/** The name the list keeps for its first provider, without the count beside it. */
const firstName = () => (providers()[0]?.textContent ?? "").replace(/\d+$/, "");

test("the step list opens what was open in this browser, and the server's page still fits", async () => {
  twoSteps();
  await show(<StepsPanel />);
  expect(openProviders()).not.toContain(true);
  await act(async () => providers()[0]?.click());
  expect(openProviders()[0]).toBe(true);
  expect(JSON.parse(localStorage.getItem(OPEN_KEY) ?? "")).toEqual([firstName()]);
  await act(async () => root?.unmount());

  const page = document.createElement("div");
  // The server knows nothing of this browser: every provider is closed there.
  page.innerHTML = renderToString(<StepsPanel />);
  document.body.replaceChildren(page);
  expect(openProviders()).not.toContain(true);
  const problems: unknown[] = [];
  await act(async () => {
    root = hydrateRoot(page, <StepsPanel />, { onRecoverableError: (error) => problems.push(error) });
  });
  expect(problems).toEqual([]);
  expect(openProviders()[0]).toBe(true);
  expect(openProviders().slice(1)).not.toContain(true);
});

test("the step list stays as it is when another tab stores something else", async () => {
  twoSteps();
  await show(<StepsPanel />);
  localStorage.setItem("sw.workflows.step-list-open", JSON.stringify([firstName()]));
  await show(<StepsPanel />);
  await act(async () => useWorkflowBuilderStore.getState().openPicker({ mode: "step", at: { from: "trigger", kind: "next" } }));
  expect(openProviders()).not.toContain(true);
});

test("the step list opens and closes in a browser that keeps nothing", async () => {
  const refuse = () => {
    throw new Error("Not allowed");
  };
  Object.defineProperty(scope, "localStorage", { value: { getItem: refuse, setItem: refuse }, configurable: true, writable: true });
  try {
    twoSteps();
    await show(<StepsPanel />);
    await act(async () => providers()[0]?.click());
    expect(openProviders()[0]).toBe(true);
    await act(async () => providers()[0]?.click());
    expect(openProviders()[0]).toBe(false);
  } finally {
    Object.defineProperty(scope, "localStorage", { value: window.localStorage, configurable: true, writable: true });
  }
});

test("a parent that draws again doesn't ask Twitch again, and the last callback hears the match", async () => {
  const slow = later<Awaited<ReturnType<typeof findTwitchChannels>>>();
  findTwitchChannels.mockReturnValue(slow.promise);
  const heard: string[] = [];
  const hint = (name: string) => <TwitchLookupHint kind="channel" value="ann" onPick={() => {}} onFound={(match) => heard.push(`${name}:${match.key}`)} />;
  await show(hint("old"));
  await until(() => findTwitchChannels.mock.calls.length === 1);
  await show(hint("new"));
  await slow.answer({ exact: true, matches: [{ id: "7", name: "Ann", login: "ann", image: "" }], error: null });
  expect(text()).toContain("Found on Twitch: Ann");
  expect(heard).toEqual(["new:7"]);
  expect(findTwitchChannels).toHaveBeenCalledTimes(1);
});

type Answer = { data: string; error: null } | { data: null; error: string };
function Loader({ load }: { load: () => Promise<Answer> }) {
  const state = useLoad(load);
  return (
    <button type="button" onClick={state.retry}>
      {state.status === "ready" ? state.data : state.status === "failed" ? state.error : "Loading"}
    </button>
  );
}

test("something else to load, or another try, goes back to loading and drops the old answer", async () => {
  const slowA = later<Answer>();
  const loadA = mock(() => slowA.promise);
  const loadB = mock(async (): Promise<Answer> => ({ data: null, error: "B failed" }));
  await show(<Loader load={loadA} />);
  expect(text()).toBe("Loading");
  await show(<Loader load={loadB} />);
  expect(text()).toBe("B failed");
  await slowA.answer({ data: "A", error: null });
  expect(text()).toBe("B failed");

  const again = later<Answer>();
  loadB.mockReturnValueOnce(again.promise);
  await act(async () => document.querySelector("button")?.click());
  expect(text()).toBe("Loading");
  await again.answer({ data: "B", error: null });
  expect(text()).toBe("B");
  expect(loadA).toHaveBeenCalledTimes(1);
  expect(loadB).toHaveBeenCalledTimes(2);
});
