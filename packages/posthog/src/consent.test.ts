import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import posthog from "posthog-js";
import { denyConsent, grantConsent, hasGrantedConsent, onConsentGranted } from "./consent";
import { initPostHog } from "./init";
import { openTestBrowser, until, type SentEvent } from "./lib/test-browser";
import { countPageView } from "./page-count";

const browser = openTestBrowser();
beforeAll(() => initPostHog({ key: "phc_test" }));
afterAll(() => browser.close());

const names = (sent: SentEvent[]) => sent.map((one) => one.event);

describe("consent", () => {
  // A page that just opened, with the banner on it.
  beforeEach(() => {
    posthog.clear_opt_in_out_capturing();
    browser.goTo("/pricing");
  });

  it("an accept starts recording, counts the page it happened on and tells listeners", async () => {
    let granted = 0;
    const stop = onConsentGranted(() => granted++);
    countPageView();
    grantConsent();
    stop();

    const sent = await browser.received("$pageview");
    await until(() => posthog.sessionRecordingStarted(), () => "a recording");
    expect(sent.map((one) => [one.event, one.properties.$current_url])).toEqual([
      ["$opt_in", "https://streamwizard.org/pricing"],
      ["$pageview", "https://streamwizard.org/pricing"],
    ]);
    expect(granted).toBe(1);
    expect(hasGrantedConsent()).toBe(true);
  });

  it("a decline counts the page it happened on once, starts no recording and says how it arrived", async () => {
    countPageView();
    denyConsent("button");
    const sent = await browser.received("consent_declined");
    expect(posthog.sessionRecordingStarted()).toBe(false);
    expect(names(sent)).toEqual(["$pageview", "consent_declined"]);
    expect(sent[0]?.properties.$current_url).toBe("https://streamwizard.org/pricing");
    expect(sent[1]?.properties.via).toBe("button");
  });

  it("a decline from the browser itself counts the page once, whichever comes first", async () => {
    countPageView();
    denyConsent("gpc");
    const pageFirst = await browser.received("consent_declined");
    expect(names(pageFirst).sort()).toEqual(["$pageview", "consent_declined"]);
    expect(pageFirst.at(-1)?.properties.via).toBe("gpc");

    posthog.clear_opt_in_out_capturing();
    denyConsent("gpc");
    countPageView();
    expect(names(await browser.received("$pageview")).sort()).toEqual(["$pageview", "consent_declined"]);
  });

  it("after a decline nothing sent can be tied to a browser or an account", async () => {
    countPageView();
    denyConsent("button");
    browser.show('<button class="buy">Buy</button>');
    browser.click(".buy");
    for (const { event, properties, $set, $set_once } of await browser.received("$autocapture")) {
      expect([event, properties.distinct_id]).toEqual([event, "$posthog_cookieless"]);
      expect(properties.$device_id ?? null).toBeNull();
      expect(properties.$process_person_profile).toBe(false);
      expect([$set, $set_once]).toEqual([undefined, undefined]);
    }
    expect(Object.keys(localStorage).filter((key) => key.startsWith("ph_"))).toEqual([]);
  });
});
