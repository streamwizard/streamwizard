import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import posthog from "posthog-js";
import { grantConsent } from "./consent";
import { initPostHog, startReplay } from "./init";
import { openTestBrowser, until } from "./lib/test-browser";
import { countPageView } from "./page-count";

const browser = openTestBrowser();
beforeAll(async () => {
  initPostHog({ key: "phc_test" });
  grantConsent();
  countPageView();
  await browser.received("$pageview");
});
afterAll(() => browser.close());

// A clip in the list on /dashboard/clips, as clips-details-view.tsx draws it.
const CLIP = `
  <div class="clip-row">
    <button class="play" data-attr="play-clip" aria-label="Play clip: Secret clip title">
      <img alt="Secret clip title" src="/_next/image?url=https%3A%2F%2Fcdn.example%2FSecretMaker.png" srcset="/SecretMaker.png 1x" />
    </button>
    <button class="name" title="Secret clip title">Secret clip title</button>
    <button class="maker" title="SecretMaker"><span aria-label="SecretMaker">SecretMaker</span></button>
    <a class="folder" href="/dashboard/clips/Secret folder?search_query=secret+words">Secret folder</a>
    <a class="next" href="/dashboard/clips?search_query=secret+words&amp;page=2">2</a>
    <a class="site" href="https://clips.twitch.tv/create?q=secret+words">Twitch</a>
    <a class="on-twitch" target="_blank" href="https://www.twitch.tv/secretmaker/clip/SecretClip">Open on Twitch</a>
    <a class="download" download="Secret clip title-original.mp4"></a>
    <div class="option" cmdk-item="" data-value="0 Secret reward">Secret reward</div>
  </div>`;

describe("what the SDK sends", () => {
  it("sends a click on a clip without its title or a name", async () => {
    browser.goTo("/dashboard/clips");
    browser.show(CLIP);
    for (const target of [".play img", ".name", ".maker span", ".folder", ".next", ".site", ".on-twitch", ".download"]) {
      browser.click(target);
      const sent = JSON.stringify(await browser.received("$autocapture"));
      expect(sent.toLowerCase()).not.toContain("secret");
    }
  });

  it("still says what was clicked", async () => {
    browser.goTo("/dashboard/clips");
    browser.show(CLIP);
    browser.click(".play img");
    browser.click(".next");
    const [image, next] = (await browser.received("$autocapture")).map((one) => one.properties.$elements_chain);
    expect(image).toStartWith("img:");
    expect(image).toContain('attr__data-attr="play-clip"');
    expect(image).toContain("div.clip-row:");
    expect(next).toContain('attr__href="/dashboard/clips"');
  });

  it("sends a clip search without the search text", async () => {
    browser.goTo("/dashboard/clips?search_query=secret+words&creator_id=123456&utm_source=discord");
    countPageView();
    const events = await browser.received("$pageview");
    for (const { properties } of events) {
      expect(properties.$current_url).toBe("https://streamwizard.org/dashboard/clips?utm_source=discord");
    }
    expect(JSON.stringify(events)).not.toMatch(/secret|123456/);
  });

  it("sends no page title: a VOD's page is named after the VOD", async () => {
    browser.goTo("/dashboard/vods/7", "Secret stream title - VOD");
    countPageView();
    const events = await browser.received("$pageview");
    expect(events.map((one) => one.properties.$pathname)).toContain("/dashboard/vods/7");
    expect(JSON.stringify(events)).not.toContain("Secret");
  });

  it("records the list without the titles, names and searches in it", async () => {
    browser.goTo("/dashboard/clips?search_query=secret+words&utm_source=discord", "Secret stream title - VOD");
    browser.show(CLIP);
    posthog.stopSessionRecording();
    startReplay();
    await until(() => posthog.sessionRecordingStarted(), () => "a recording");
    browser.click(".play");
    browser.leave();
    const recording = (await browser.received("$snapshot")).filter((one) => one.event === "$snapshot");
    const text = JSON.stringify(recording);
    expect(text).toContain('"class":"clip-row"');
    expect(text).toContain('"aria-label":"**** ***** ****** **** *****"');
    expect(text).toContain('"href":"https://streamwizard.org/dashboard/clips?utm_source=discord"');
    expect(text.toLowerCase()).not.toContain("secret");
  });

  it("says that a visitor came from an ad, without the id the ad gave them", async () => {
    browser.goTo("/pricing?gclid=one-person&utm_content=reader%40example.com&utm_medium=cpc");
    countPageView();
    const events = await browser.received("$pageview");
    expect(JSON.stringify(events)).not.toMatch(/one-person|reader/);
    expect(events.at(-1)?.properties).toMatchObject({ gclid: "<masked>", utm_medium: "cpc" });
  });
});
