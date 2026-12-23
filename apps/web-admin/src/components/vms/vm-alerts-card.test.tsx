import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { toast } from "sonner";
import { REQUEST_FAILURE_MESSAGES } from "@/lib/actions/request-failure";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
let answer: () => Promise<{ error?: string }>;
const save = spyOn(await import("@/actions/vms/alerts"), "setVmAlerts").mockImplementation(() => answer());
const toasts: string[] = [];
spyOn(toast, "error").mockImplementation((message) => toasts.push(String(message)));
const { VmAlertsCard } = await import("./vm-alerts-card");

const rules = ["vm.down", "vm.cpu"].map((id) => ({ id, title: id, description: "" }));
const card = (initialEnabled: string[] | null) => (
  <VmAlertsCard host="pve1" vmid={101} rules={rules} initialEnabled={initialEnabled} />
);
const switches = () => [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
const on = () => switches().filter((one) => one.getAttribute("aria-checked") === "true").map((one) => one.id);

beforeEach(() => {
  save.mockClear();
  toasts.length = 0;
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("alerts that couldn't be read have no switches, until a refresh reads them", async () => {
  await dom.render(card(null));
  expect(switches()).toHaveLength(0);
  expect(dom.text()).toContain("Couldn't load which alerts are on");
  await dom.render(card(["vm.down"]));
  expect(on()).toEqual(["vm-alert-vm.down"]);
});

test("a flip sends the other alerts along", async () => {
  answer = async () => ({});
  await dom.render(card(["vm.down"]));
  await act(async () => switches()[1]!.click());
  expect(save.mock.calls).toEqual([["pve1", 101, ["vm.down", "vm.cpu"]]]);
  expect(on()).toHaveLength(2);
});

test.each<[string, () => Promise<{ error?: string }>, string]>([
  ["is refused", async () => ({ error: "Unknown VM" }), "Unknown VM"],
  ["gets no answer", () => Promise.reject(new TypeError("Failed to fetch")), REQUEST_FAILURE_MESSAGES.unreachable],
])("a flip that %s goes back", async (_, reply, message) => {
  answer = reply;
  await dom.render(card(["vm.down"]));
  await act(async () => switches()[1]!.click());
  expect(on()).toEqual(["vm-alert-vm.down"]);
  expect(toasts).toEqual([message]);
});
