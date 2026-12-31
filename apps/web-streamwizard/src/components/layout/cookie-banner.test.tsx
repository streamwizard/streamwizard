import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { StrictMode } from "react";
import { installDom } from "../../../test/dom";

let status = "pending";
let browserSaysNo = false;
const grantConsent = mock(() => void (status = "granted"));
const denyConsent = mock<(via: string) => void>(() => void (status = "denied"));
const posthog = await import("@repo/posthog");
mock.module("@repo/posthog", () => ({
  ...posthog,
  getConsentStatus: () => status,
  hasGlobalPrivacyControl: () => browserSaysNo,
  grantConsent,
  denyConsent,
}));

const dom = await installDom();
const { renderToString } = await import("react-dom/server");
const { CookieBanner } = await import("./cookie-banner");
const page = (
  <StrictMode>
    <CookieBanner />
  </StrictMode>
);

const QUESTION = "We use cookies";
const spaceForBanner = () => document.documentElement.style.getPropertyValue("--cookie-banner-space");

beforeEach(() => {
  status = "pending";
  browserSaysNo = false;
  grantConsent.mockClear();
  denyConsent.mockClear();
});
afterEach(() => dom.unmount());
afterAll(() => dom.restore());

test("the server's page has no banner, and the browser adds it for a visitor who hasn't answered", async () => {
  const html = renderToString(page);
  expect(html).toBe("");
  expect(await dom.hydrate(html, page)).toEqual([]);
  expect(dom.text()).toContain(QUESTION);
  expect(spaceForBanner()).not.toBe("");
});

test("an answer closes the banner for good", async () => {
  for (const [button, answer] of [["PogChamp, let's go ✅", grantConsent], ["Nah, I'm lurking", denyConsent]] as const) {
    status = "pending";
    await dom.show(page);
    await dom.click(button);
    expect(answer).toHaveBeenCalledTimes(1);
    expect([dom.text(), spaceForBanner()]).toEqual(["", ""]);
    await dom.unmount();
    await dom.show(page);
    expect(dom.text()).toBe("");
    await dom.unmount();
  }
  expect(denyConsent).toHaveBeenCalledWith("button");
});

test("the banner closes too when the browser can't keep the answer", async () => {
  denyConsent.mockImplementationOnce(() => {});
  await dom.show(page);
  await dom.click("Nah, I'm lurking");
  expect(dom.text()).toBe("");
});

test("an answer in another tab doesn't take away the banner somebody is reading here", async () => {
  await dom.show(page);
  status = "granted";
  await dom.show(<StrictMode><CookieBanner /></StrictMode>);
  expect(dom.text()).toContain(QUESTION);
});

test("a browser that already says no is never asked, and that no is recorded once", async () => {
  browserSaysNo = true;
  await dom.hydrate(renderToString(page), page);
  expect(dom.text()).toBe("");
  expect(denyConsent.mock.calls).toEqual([["gpc"]]);
});

test("someone who answered before sees nothing, and nothing is recorded again", async () => {
  status = "granted";
  browserSaysNo = true;
  await dom.hydrate(renderToString(page), page);
  expect(dom.text()).toBe("");
  expect(denyConsent).not.toHaveBeenCalled();
});
