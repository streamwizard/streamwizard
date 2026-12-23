import { describe, expect, test } from "bun:test";
import { describeLink, looksLikeAddress, matchTargets, type LinkTarget } from "./links";

const SITE = "https://site.test";
const TARGETS: LinkTarget[] = [
  { label: "Set up audio", href: "#set-up-audio", hint: "On this page" },
  { label: "OBS setup guide", href: "/guides/obs-setup", hint: "Guide", live: true },
  { label: "Clip tips", href: "/blog/clip-tips", hint: "Blog post · not live", live: false },
];

describe("describeLink", () => {
  const describe = (href: string) => describeLink(href, TARGETS, SITE);

  test("one of our pages has its title, and opens on the site", () => {
    expect(describe("/guides/obs-setup")).toEqual({
      title: "OBS setup guide",
      note: null,
      open: "https://site.test/guides/obs-setup",
    });
    expect(describe("/guides/obs-setup#audio")).toMatchObject({
      title: "OBS setup guide",
      open: "https://site.test/guides/obs-setup#audio",
    });
  });

  test("a draft says it isn't live, and has nothing to open", () => {
    expect(describe("/blog/clip-tips")).toEqual({ title: "Clip tips", note: "Not live yet", open: null });
  });

  test("another website is its address without the noise", () => {
    expect(describe("https://www.twitch.tv/")).toEqual({ title: "twitch.tv", note: null, open: "https://www.twitch.tv/" });
    expect(describe("https://obsproject.com/download?os=mac").title).toBe("obsproject.com/download");
  });

  test("a heading, an email address and any other page on the site", () => {
    expect(describe("#set-up-audio")).toEqual({ title: "Set up audio", note: "On this page", open: null });
    expect(describe("mailto:sam@example.com")).toMatchObject({ title: "sam@example.com", note: "Email" });
    expect(describe("/pricing")).toMatchObject({ title: "/pricing", open: "https://site.test/pricing" });
    expect(describeLink("/pricing", TARGETS, null).open).toBeNull();
  });

  test("an address that can't be read never breaks the bar", () => {
    expect(describe("javascript:alert(1)")).toMatchObject({ open: null });
    expect(describe("mailto:100%@example.com").title).toBe("100%@example.com");
  });
});

test("an address is told apart from words to search for", () => {
  for (const typed of ["https://x.test", "www.twitch.tv", "x.com?a=1", "sam@example.com", "/pricing", "#top"])
    expect(looksLikeAddress(typed)).toBe(true);
  for (const typed of ["obs", "set up obs.com", "clip tips"]) expect(looksLikeAddress(typed)).toBe(false);
});

test("a search finds pages by any of their words", () => {
  expect(matchTargets(TARGETS, "guide OBS").map((target) => target.label)).toEqual(["OBS setup guide"]);
});

test("a heading with a curly quote is found with a straight one", () => {
  const targets = [{ label: "Why it doesn’t work", href: "#why", hint: "On this page" }];
  expect(matchTargets(targets, "doesn't")).toEqual(targets);
});
