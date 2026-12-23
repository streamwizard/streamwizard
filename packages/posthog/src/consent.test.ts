import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import posthog from "posthog-js";
import { denyConsent, grantConsent, hasGrantedConsent, onConsentGranted } from "./consent";
import { initPostHog } from "./init";
import { openTestBrowser, until } from "./lib/test-browser";

const browser = openTestBrowser();
beforeAll(() => initPostHog({ key: "phc_test" }));
afterAll(() => browser.close());

describe("consent", () => {
  beforeEach(() => browser.goTo("/dashboard"));

  it("a decline starts no recording and is counted once, with how it arrived", async () => {
    denyConsent("button");
    const sent = await browser.received("consent_declined");
    expect(posthog.sessionRecordingStarted()).toBe(false);
    expect(sent.map((one) => [one.event, one.properties.via])).toEqual([["consent_declined", "button"]]);
  });

  it("tells a banner decline apart from the browser answering for them", async () => {
    denyConsent("gpc");
    const sent = await browser.received("consent_declined");
    expect(sent.map((one) => one.properties.via)).toEqual(["gpc"]);
  });

  it("an accept starts recording, counts the page it happened on and tells listeners", async () => {
    let granted = 0;
    const stop = onConsentGranted(() => granted++);
    grantConsent();
    stop();

    const sent = await browser.received("$pageview");
    await until(() => posthog.sessionRecordingStarted(), () => "a recording");
    expect(sent.map((one) => [one.event, one.properties.$current_url])).toEqual([
      ["$opt_in", "https://streamwizard.org/dashboard"],
      ["$pageview", "https://streamwizard.org/dashboard"],
    ]);
    expect(granted).toBe(1);
    expect(hasGrantedConsent()).toBe(true);
  });
});
