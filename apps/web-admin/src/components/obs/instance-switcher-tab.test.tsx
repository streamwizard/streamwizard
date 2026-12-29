import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const release = spyOn(await import("@/actions/nodes/auto-switcher"), "clearSceneOverrideForUser");
const told = spyOn((await import("sonner")).toast, "error");
const { InstanceSwitcherTab } = await import("./instance-switcher-tab");

type Props = Parameters<typeof InstanceSwitcherTab>[0];
const tab = (config: Props["config"], streamKeys: Props["streamKeys"] = { data: [], error: null }) => (
  <InstanceSwitcherTab userId="u" instanceId="i" apiUrl={null} instanceRunning={false} config={config} streamKeys={streamKeys} />
);
const forms = () => document.querySelectorAll("form").length;

afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("stream keys that couldn't be read give the reason and no form", async () => {
  await dom.render(tab({ data: null, error: null }, { data: null, error: "Couldn't load the keys." }));
  expect(dom.text()).toContain("Couldn't load the keys.");
  expect(forms()).toBe(0);
});

test("settings that couldn't be read give the reason and no form", async () => {
  await dom.render(tab({ data: null, error: "Couldn't load them." }));
  expect(dom.text()).toContain("Couldn't load them.");
  expect(forms()).toBe(0);
});

test("a streamer without settings gets an empty form", async () => {
  await dom.render(tab({ data: null, error: null }));
  expect(forms()).toBe(1);
});

test("a release that got no answer says so, and can be pressed again", async () => {
  const held = { enabled: true, override_scene_uuid: "b", override_scene_name: "BRB" } as AutoSwitcherConfigRow;
  release.mockRejectedValue(new TypeError("Failed to fetch"));
  await dom.render(tab({ data: held, error: null }));

  await dom.click("Release");
  expect(told).toHaveBeenCalledTimes(1);
  expect(dom.button("Release").disabled).toBe(false);
});
