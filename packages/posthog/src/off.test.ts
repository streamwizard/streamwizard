import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import posthog from "posthog-js";
import { denyConsent, grantConsent } from "./consent";
import { captureEvent, captureEventOnLeave } from "./events";
import { identifyUser, resetUser } from "./identity";
import { openTestBrowser } from "./lib/test-browser";
import { countPageView } from "./page-count";

// A page where initPostHog never ran. The other tests share this SDK and may have
// started it, so here it only says that it isn't, and nothing really reaches it.
const browser = openTestBrowser();
const wasLoaded = posthog.__loaded;
const sending = [
  spyOn(posthog, "capture").mockImplementation(() => undefined),
  spyOn(posthog, "identify").mockImplementation(() => {}),
  spyOn(posthog, "reset").mockImplementation(() => {}),
];
const optIn = spyOn(posthog, "opt_in_capturing").mockImplementation(() => {});
const optOut = spyOn(posthog, "opt_out_capturing").mockImplementation(() => {});
const record = spyOn(posthog, "startSessionRecording").mockImplementation(() => {});

beforeAll(() => {
  posthog.__loaded = false;
});
afterAll(() => {
  posthog.__loaded = wasLoaded;
  for (const spy of [...sending, optIn, optOut, record]) spy.mockRestore();
  browser.close();
});

it("asks the SDK to send nothing while it is off, and still keeps the cookie choice", () => {
  countPageView();
  captureEvent("consent_declined", { via: "button" });
  captureEventOnLeave("consent_declined", { via: "button" });
  identifyUser("user");
  resetUser();
  denyConsent("button");
  grantConsent();
  expect(sending.map((spy) => spy.mock.calls)).toEqual([[], [], []]);
  expect(optOut).toHaveBeenCalledTimes(1);
  // Without this the SDK sends its own $opt_in event.
  expect(optIn.mock.calls).toEqual([[{ captureEventName: null }]]);
});
