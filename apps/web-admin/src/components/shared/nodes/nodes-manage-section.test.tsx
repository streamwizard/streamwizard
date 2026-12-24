import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test, type Mock } from "bun:test";
import { act } from "react";
import type { IngestNode } from "@repo/supabase/queries/ingest/nodes";
import type { ObsNode } from "@repo/supabase/queries/obs-nodes/nodes";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { toast } = await import("sonner");
const toastError = spyOn(toast, "error");
// The timers that end the wait for an answer: kept here and run by hand.
let limits: (() => void)[] = [];
const { setTimeout: realSetTimeout } = globalThis;
spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => {
  if (ms < 30_000) return realSetTimeout(run, ms);
  limits.push(run);
}) as unknown as typeof setTimeout);

const obs = await import("@/actions/nodes/obs");
const ingest = await import("@/actions/nodes/ingest");
/** The same test runs both kinds, so the answers are loosely typed. */
type Action = Mock<() => Promise<unknown>>;
const obsActions = {
  create: spyOn(obs, "createNodeAction") as unknown as Action,
  update: spyOn(obs, "updateNodeAction") as unknown as Action,
  remove: spyOn(obs, "deleteNodeAction") as unknown as Action,
};
const ingestActions = {
  create: spyOn(ingest, "createIngestNodeAction") as unknown as Action,
  update: spyOn(ingest, "updateIngestNodeAction") as unknown as Action,
  remove: spyOn(ingest, "deleteIngestNodeAction") as unknown as Action,
};
const { NO_ANSWER_MESSAGE, REQUEST_FAILURE_MESSAGES } = await import("@/lib/actions/request-failure");
const { NodesSection } = await import("@/components/obs/nodes-section");
const { IngestNodesSection } = await import("@/components/ingest/ingest-nodes-section");

const shared = { id: "4d9f3f0e-5f5c-4d0b-9f0e-0f6f3c1d2a10", name: "box-1", status: "linked", created_at: "2026-12-01T12:00:00Z" };
const obsNode = { ...shared, api_url: "http://100.64.0.10:3000", max_instances: 4 } as ObsNode;
const ingestNode = { ...shared, max_concurrent_sessions: null, public_hostname: null } as IngestNode;

const KINDS = [
  {
    kind: "OBS",
    section: <NodesSection initialNodes={[obsNode]} error={null} healthByNodeId={{}} />,
    ...obsActions,
    created: { ...obsNode, id: "2", name: "box-2" },
  },
  {
    kind: "ingest",
    section: <IngestNodesSection initialNodes={[ingestNode]} error={null} />,
    ...ingestActions,
    created: { ...ingestNode, id: "2", name: "box-2" },
  },
];

const dialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]');
const type = (value: string) =>
  act(async () => {
    const field = dialog()!.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const isOff = (name: string) => (dom.button(name) as HTMLButtonElement).disabled;
const runOutOfTime = () => act(async () => limits.splice(0).forEach((end) => end()));
const never = () => new Promise<never>(() => {});

beforeEach(() => {
  limits = [];
  toastError.mockClear();
});
afterEach(() => dom.unmount());
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

describe.each(KINDS)("$kind nodes", ({ section, create, update, remove, created }) => {
  test("a new node joins the list, with its install command", async () => {
    create.mockResolvedValue({ data: { node: created, rawToken: "t", installCommand: "curl | sh" }, error: null });
    await dom.render(section);
    await dom.click("Add node");
    await type("box-2");
    await dom.click("Create node");
    await dom.until(() => !dialog());
    expect(dom.text()).toContain("curl | sh");
    expect(dom.text()).toContain("box-2");
  });

  test("a request that fails leaves every dialog usable", async () => {
    for (const action of [create, update, remove]) action.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
    await dom.render(section);

    await dom.click("Add node");
    await type("box-2");
    await dom.click("Create node");
    expect(isOff("Create node")).toBe(false);
    await dom.click("Close");
    await dom.until(() => !dialog());

    await dom.click("Edit");
    await dom.click("Save changes");
    expect(isOff("Save changes")).toBe(false);
    await dom.click("Close");
    await dom.until(() => !dialog());

    await dom.click("Delete");
    await type("box-1");
    await act(async () => dialog()!.querySelectorAll("button")[1]!.click());
    expect(isOff("Keep it")).toBe(false);
    await dom.click("Keep it");
    await dom.until(() => !dialog());

    expect(toastError.mock.calls.map(([text]) => text)).toEqual(Array(3).fill(REQUEST_FAILURE_MESSAGES.unreachable));
  });

  test("a delete that is never answered ends with a message, and the dialog closes", async () => {
    remove.mockImplementation(never);
    await dom.render(section);
    await dom.click("Delete");
    await type("box-1");
    await act(async () => dialog()!.querySelectorAll("button")[1]!.click());
    expect(isOff("Keep it")).toBe(true);
    await runOutOfTime();
    expect(toastError.mock.calls).toEqual([[NO_ANSWER_MESSAGE, { id: undefined }]]);
    await dom.click("Keep it");
    await dom.until(() => !dialog());
    expect(dom.text()).toContain("box-1");
  });

  test("a create that is never answered ends with a message, and can be tried again", async () => {
    create.mockImplementation(never);
    await dom.render(section);
    await dom.click("Add node");
    await type("box-2");
    await dom.click("Create node");
    expect(isOff("Creating…")).toBe(true);
    await runOutOfTime();
    expect(toastError.mock.calls).toEqual([[NO_ANSWER_MESSAGE, { id: undefined }]]);
    expect(isOff("Create node")).toBe(false);
  });
});
