import { afterAll, expect, mock, spyOn, test } from "bun:test";
import * as nodeActions from "@/actions/nodes/obs";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
// The viewer clears it, as a browser allows; happy-dom's is read-only.
Object.defineProperty(window, "opener", { value: null, writable: true });
const realNavigation = await import("next/navigation");
const link = new URLSearchParams({ nodeId: "node-1", instanceId: "instance-1", name: "Ann's OBS" });
mock.module("next/navigation", () => ({ ...realNavigation, useSearchParams: () => link }));
spyOn(nodeActions, "getInstanceNodeApiUrlAction").mockResolvedValue({ data: { apiUrl: "https://node.example" }, error: null });
spyOn(nodeActions, "mintAdminNodeTokenAction").mockResolvedValue({ data: { token: "node-token" }, error: null });
// The node: ready at once, and gives a ticket.
spyOn(globalThis, "fetch").mockImplementation((async () => Response.json({ ticket: "t" })) as unknown as typeof fetch);
const { AdminObsDesktopView } = await import("./admin-obs-desktop-view");

afterAll(async () => {
  await dom.unmount();
  mock.restore();
  mock.module("next/navigation", () => realNavigation);
  await dom.restore();
});

test("the desktop opens without access to what the admin copied", async () => {
  await dom.render(<AdminObsDesktopView />);
  const frame = () => document.querySelector("iframe");
  await dom.until(() => frame() !== null);
  expect(frame()?.src).toBe("https://node.example/admin/instances/instance-1/selkies/#token=t");
  expect(frame()?.allow).toBe("clipboard-write; autoplay; fullscreen");
});
