import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { ObsNode, ObsNodeInstanceOwner } from "@repo/supabase/queries/obs-nodes/nodes";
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
spyOn(await import("@/hooks/use-node-metrics-stream"), "useNodeMetricsStream").mockReturnValue({ status: "live", latest: null, buffer: [] });

const actions = await import("@/actions/nodes/obs");
const list = spyOn(actions, "listNodeInstancesAction");
const toggle = spyOn(actions, "toggleInstanceAdminAction");
const remove = spyOn(actions, "removeInstanceAdminAction");
const { NO_ANSWER_MESSAGE, REQUEST_FAILURE_MESSAGES } = await import("@/lib/actions/request-failure");
const { NotUpToDate } = await import("@/components/layout/not-up-to-date");
const { NodeDetailClient } = await import("./node-detail-client");
const { RemoveInstanceDialog } = await import("./remove-instance-dialog");

const node = { id: "4d9f3f0e-5f5c-4d0b-9f0e-0f6f3c1d2a10", name: "box-1", status: "linked", api_url: "http://100.64.0.10:3000" } as ObsNode;
const instance = { id: "7c1f3f0e-5f5c-4d0b-9f0e-0f6f3c1d2a11", container_name: "obs-one", status: "running", owner_name: "Streamer" } as ObsNodeInstanceOwner;
const dialog = () => document.querySelector('[role="alertdialog"]');
const isOff = (name: string) => (dom.button(name) as HTMLButtonElement).disabled;
const never = () => new Promise<never>(() => {});
const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const runOutOfTime = () => act(async () => limits.splice(0).forEach((end) => end()));

beforeEach(() => {
  limits = [];
  toastError.mockClear();
  list.mockResolvedValue({ data: [instance], error: null });
});
afterEach(() => dom.unmount());
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("Stop is there again when the node refuses, can't be reached or never answers", async () => {
  await dom.render(<NodeDetailClient node={node} />);
  await dom.until(() => dom.text().includes("Streamer"));

  toggle.mockResolvedValue({ data: null, error: "Instance operation already in progress" });
  await dom.click("Stop");
  expect(isOff("Stop")).toBe(false);

  toggle.mockImplementation(offline);
  await dom.click("Stop");
  expect(isOff("Stop")).toBe(false);

  toggle.mockImplementation(never);
  await dom.click("Stop");
  expect(isOff("Working…")).toBe(true);
  await runOutOfTime();
  expect(isOff("Stop")).toBe(false);

  expect(toastError.mock.calls.map(([text]) => text)).toEqual([
    "Instance operation already in progress",
    REQUEST_FAILURE_MESSAGES.unreachable,
    NO_ANSWER_MESSAGE,
  ]);
});

test("the remove dialog can be closed after a request that failed or was never answered", async () => {
  const onClose = mock(() => {});
  const onRemoved = mock(() => {});
  await dom.render(<RemoveInstanceDialog nodeId={node.id} instance={instance} onClose={onClose} onRemoved={onRemoved} />);

  remove.mockImplementation(offline);
  await dom.click("Remove");
  expect(isOff("Keep it")).toBe(false);

  remove.mockImplementation(never);
  await dom.click("Remove");
  expect(isOff("Keep it")).toBe(true);
  await runOutOfTime();
  expect(isOff("Keep it")).toBe(false);
  expect(dialog()).not.toBeNull();
  await dom.click("Keep it");

  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onRemoved).not.toHaveBeenCalled();
  expect(toastError.mock.calls.map(([text]) => text)).toEqual([REQUEST_FAILURE_MESSAGES.unreachable, NO_ANSWER_MESSAGE]);
});

test("instances that couldn't be read never read as an empty node", async () => {
  const page = (
    <>
      <NotUpToDate />
      <NodeDetailClient node={node} />
    </>
  );
  list.mockResolvedValue({ data: null, error: "Couldn't load them." });
  await dom.render(page);
  await dom.until(() => dom.text().includes("Couldn't load the instances"));
  expect(dom.text()).not.toContain("No instances on this node");
  expect(dom.text()).toContain("Not up to date");
  await dom.unmount();

  list.mockResolvedValue({ data: [], error: null });
  await dom.render(page);
  await dom.until(() => dom.text().includes("No instances on this node"));
  expect(dom.text()).not.toContain("Not up to date");
});
