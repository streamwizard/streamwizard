import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";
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

test("the camera is one of the streamer's stream keys, and starts at the saved one", async () => {
  const keys = ["Front", "Back"].map((label, index) => ({ id: `k${index}`, label, stream_key_prefix: "a3f9c2e1" })) as IngestStreamKey[];
  const saved = { enabled: true, pinned_stream_key_id: "k1", pinned_stream_key_label: "Back" } as AutoSwitcherConfigRow;
  await dom.render(tab({ data: saved, error: null }, { data: keys, error: null }));
  await dom.click([...document.querySelectorAll("button")].find((one) => one.textContent?.startsWith("More options"))!.textContent!);
  const field = [...document.querySelectorAll("label")].find((one) => one.textContent === "Only watch one camera")!.parentElement!;
  expect(field.querySelector('[role="combobox"]')?.textContent).toBe("Back");
  expect([...field.querySelectorAll("option")].map((one) => one.textContent)).toEqual(["Your most recent stream", "Front", "Back"]);
});
