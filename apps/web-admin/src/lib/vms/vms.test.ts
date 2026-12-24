import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { ProxmoxVmAlertSettingsRow } from "@repo/supabase/queries/platform/proxmox";

const metrics = await import("@repo/metrics");
spyOn(metrics, "queryLatestProxmoxGuests").mockImplementation(async () => [
  { nodename: "pve1", vmid: 101, name: "web", type: "qemu", status: "running", tags: ["streamwizard"], time: new Date().toISOString(), fields: {} },
]);
spyOn(metrics, "queryLatestProxmoxNodes").mockResolvedValue([]);
spyOn(metrics, "queryProxmoxGuestSnapshot").mockResolvedValue([]);
spyOn(metrics, "queryProxmoxGuestSparklines").mockResolvedValue([]);
spyOn(metrics, "queryProxmoxNodeSnapshot").mockResolvedValue([]);
spyOn(metrics, "queryProxmoxStorages").mockResolvedValue([]);
let settings: () => Promise<ProxmoxVmAlertSettingsRow[]>;
spyOn(await import("@repo/supabase/queries/platform/proxmox"), "getVmAlertSettings").mockImplementation(() => settings());
const warn = spyOn(console, "warn").mockImplementation(() => {});
const { getVm } = await import("./vms");

beforeEach(() => warn.mockClear());
afterAll(() => mock.restore());

test("a VM without saved alerts has none on", async () => {
  settings = async () => [];
  expect((await getVm("pve1", 101))?.alertRules).toEqual([]);
});

test("alert settings that couldn't be read are unknown, not off, and the VM still shows", async () => {
  settings = () => Promise.reject(new Error("db down"));
  expect(await getVm("pve1", 101)).toMatchObject({ guest: { name: "web" }, alertRules: null, failed: ["alert settings"] });
  expect(warn).toHaveBeenCalledTimes(1);
});
