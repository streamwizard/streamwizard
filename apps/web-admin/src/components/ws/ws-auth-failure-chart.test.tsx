import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { SWRConfig } from "swr";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
let answer: unknown;
spyOn(globalThis, "fetch").mockImplementation((async () => Response.json(answer)) as unknown as typeof fetch);
const { WsAuthFailureChart } = await import("./ws-auth-failure-chart");
const chart = () =>
  dom.render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <WsAuthFailureChart initialData={[]} />
    </SWRConfig>,
  );

beforeEach(() => {
  answer = { authFailures: [] };
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("the all-clear goes away when a later poll can't read the failures", async () => {
  await chart();
  expect(dom.text()).toContain("No auth failures in this time range");
  await dom.unmount();
  answer = { authFailures: null };
  await chart();
  await dom.until(() => dom.text().includes("Couldn't load"));
  expect(dom.text()).not.toContain("No auth failures");
});
