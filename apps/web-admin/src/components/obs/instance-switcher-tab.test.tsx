import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { InstanceSwitcherTab } = await import("./instance-switcher-tab");

const tab = (config: { data: null; error: string | null }) => (
  <InstanceSwitcherTab userId="u" instanceId="i" apiUrl={null} instanceRunning={false} config={config} />
);
const forms = () => document.querySelectorAll("form").length;

afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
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
