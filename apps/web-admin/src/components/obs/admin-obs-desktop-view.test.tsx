import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import * as nodeActions from "@/actions/nodes/obs";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
// The viewer clears it, as a browser allows; happy-dom's is read-only.
Object.defineProperty(window, "opener", { value: null, writable: true });
const realNavigation = await import("next/navigation");
const FULL_LINK = new URLSearchParams({ nodeId: "node-1", instanceId: "instance-1", name: "Ann's OBS" });
let link = FULL_LINK;
mock.module("next/navigation", () => ({ ...realNavigation, useSearchParams: () => link }));
const lookup = spyOn(nodeActions, "getInstanceNodeApiUrlAction").mockResolvedValue({ data: { apiUrl: "https://node.example" }, error: null });
spyOn(nodeActions, "mintAdminNodeTokenAction").mockResolvedValue({ data: { token: "node-token" }, error: null });
// The node: ready at once, and gives a ticket.
spyOn(globalThis, "fetch").mockImplementation((async () => Response.json({ ticket: "t" })) as unknown as typeof fetch);
const { AdminObsDesktopView } = await import("./admin-obs-desktop-view");

afterEach(async () => {
  await dom.unmount();
  link = FULL_LINK;
  lookup.mockClear();
});
afterAll(async () => {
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

test("a link without an instance says so, and asks for no node", async () => {
  link = new URLSearchParams({ nodeId: "node-1" });
  await dom.render(<AdminObsDesktopView />);
  expect(dom.text()).toContain("Missing nodeId or instanceId in the URL.");
  expect(lookup).not.toHaveBeenCalled();
});

test("a node that can't be found shows why", async () => {
  lookup.mockResolvedValueOnce({ data: null, error: "This instance is gone." });
  await dom.render(<AdminObsDesktopView />);
  await dom.until(() => dom.text().includes("This instance is gone."));
  expect(document.querySelector("iframe")).toBeNull();
});
