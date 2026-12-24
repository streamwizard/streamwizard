import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { toast } from "sonner";
import type { DataResult } from "@/lib/actions/action-error";
import type { ServerLogsData } from "@/lib/live-diagnostics/server-side";
import { installDom } from "@/lib/test-dom";

// The Server logs tab: it loads when it is first opened, and every way it can
// come back without logs says which one it is.

const dom = await installDom();
let answer: () => Promise<DataResult<ServerLogsData>>;
const load = spyOn(await import("@/actions/live-diagnostics/server-logs"), "getServerLogsAction").mockImplementation(() => answer());
spyOn(toast, "error").mockImplementation(() => "");
const { BundleTabs } = await import("./bundle-tabs");

const REF = "SWD-7K3M-Q9XA";
const openTab = async (name: string) => {
  const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((one) => one.textContent === name)!;
  await act(async () => tab.focus());
};
const show = () => dom.render(<BundleTabs diagnosticsRef={REF} files={[]} userId="user" summary={null} timeline={null} charts={null} />);

beforeEach(() => {
  load.mockClear();
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("loads once, when the tab is first opened", async () => {
  answer = async () => ({ data: { logs: [], obsLogs: [] }, error: null });
  await show();
  expect(load).not.toHaveBeenCalled();
  await openTab("Server logs");
  await openTab("Summary");
  await openTab("Server logs");
  expect(load.mock.calls).toEqual([[REF]]);
  expect(dom.text()).toContain("No log lines for this user in this range.");
  expect(dom.text()).toContain("No OBS log covers this range.");
});

test.each<[string, Partial<ServerLogsData>, string]>([
  ["no Loki here", { logs: "not_configured" }, "Not set up here"],
  ["a Loki that failed", { logs: null }, "Couldn't load this part."],
  ["a node without the log routes", { obsLogs: "not_available" }, "doesn't share its log files"],
  ["a node that failed", { obsLogs: null }, "Couldn't reach the Cloud OBS node."],
  ["no Cloud OBS", { obsLogs: "no_instance" }, "This user has no Cloud OBS."],
])("%s", async (_, data, message) => {
  answer = async () => ({ data: { logs: [], obsLogs: [], ...data }, error: null });
  await show();
  await openTab("Server logs");
  expect(dom.text()).toContain(message);
});

test("a request that gets no answer isn't asked again until Try again", async () => {
  answer = () => Promise.reject(new TypeError("Failed to fetch"));
  await show();
  await openTab("Server logs");
  expect(dom.text()).toContain("Couldn't load the server logs.");
  expect(load).toHaveBeenCalledTimes(1);
  answer = async () => ({ data: { logs: [], obsLogs: [] }, error: null });
  await dom.click("Try again");
  expect(load).toHaveBeenCalledTimes(2);
  expect(dom.text()).toContain("No log lines for this user in this range.");
});
