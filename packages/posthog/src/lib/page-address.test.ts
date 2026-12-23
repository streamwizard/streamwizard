import { describe, expect, it } from "bun:test";
import { cleanAddress } from "./page-address";

const SITE = "https://streamwizard.org";

describe("cleanAddress", () => {
  it("keeps only the parameters on the list", () => {
    expect(cleanAddress(`${SITE}/pricing?utm_source=discord&q=my+words&ref=footer`)).toBe(
      `${SITE}/pricing?utm_source=discord&ref=footer`,
    );
    expect(cleanAddress(`${SITE}/dashboard?onboarding=alerts&discordRole=failed`)).toBe(`${SITE}/dashboard?onboarding=alerts`);
    expect(cleanAddress(`${SITE}/dashboard/upgrade?feature=cloud_obs`)).toBe(`${SITE}/dashboard/upgrade?feature=cloud_obs`);
    expect(cleanAddress("/auth/auth-code-error?provider=twitch&reason=denied&state=abc")).toBe(
      "/auth/auth-code-error?provider=twitch&reason=denied",
    );
  });

  it("drops a parameter nobody has put on the list yet", () => {
    expect(cleanAddress(`${SITE}/dashboard/clips?some_new_filter=my+words&page=2`)).toBe(`${SITE}/dashboard/clips`);
  });

  it("works on an address without a page or a site", () => {
    expect(cleanAddress("?search_query=my+words")).toBe("");
    expect(cleanAddress("/dashboard/clips?search_query=my+words")).toBe("/dashboard/clips");
  });

  it("drops a kept parameter that holds an email address", () => {
    expect(cleanAddress(`${SITE}/?utm_source=mail&utm_content=someone%40example.com`)).toBe(`${SITE}/?utm_source=mail`);
  });

  it("hides the name of a clip folder, however deep", () => {
    expect(cleanAddress(`${SITE}/dashboard/clips/My%20folder/Funny?page=2`)).toBe(`${SITE}/dashboard/clips/[folder]`);
    expect(cleanAddress("/dashboard/clips/My folder")).toBe("/dashboard/clips/[folder]");
    expect(cleanAddress("/dashboard/folders/7")).toBe("/dashboard/folders/7");
  });

  it("keeps only the site of a link to Twitch, whose path holds a channel's name", () => {
    expect(cleanAddress("https://www.twitch.tv/some_channel/clip/FunnyClip?tab=1")).toBe("https://www.twitch.tv");
    expect(cleanAddress("https://dashboard.twitch.tv/u/some_channel/stream-manager")).toBe("https://dashboard.twitch.tv");
    expect(cleanAddress("https://twitch.tv/some_channel#about")).toBe("https://twitch.tv");
    expect(cleanAddress(`${SITE}/guides/twitch.tv/start`)).toBe(`${SITE}/guides/twitch.tv/start`);
  });

  it("keeps a heading after the # and nothing that looks like more", () => {
    expect(cleanAddress(`${SITE}/pricing#cloud-obs`)).toBe(`${SITE}/pricing#cloud-obs`);
    expect(cleanAddress(`${SITE}/auth#access_token=abc&type=bearer`)).toBe(`${SITE}/auth`);
  });

  it("leaves a plain page alone", () => {
    expect(cleanAddress(`${SITE}/blog/hello`)).toBe(`${SITE}/blog/hello`);
  });
});
