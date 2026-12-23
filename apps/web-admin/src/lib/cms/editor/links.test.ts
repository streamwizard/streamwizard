import { describe, expect, test } from "bun:test";
import { currentHref, describeLink, linkToAddress, looksLikeAddress, matchTargets, type LinkTarget } from "./links";

const SITE = "https://site.test";
const TARGETS: LinkTarget[] = [
  { label: "Set up audio", href: "#set-up-audio", hint: "On this page" },
  { label: "OBS setup guide", href: "/guides/obs-setup", hint: "Guide", live: true, postId: "obs" },
  { label: "Clip tips", href: "/blog/clip-tips", hint: "Blog post · not live", live: false, postId: "clips" },
];

describe("describeLink", () => {
  const describe = (href: string) => describeLink({ href }, TARGETS, SITE);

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
    expect(describeLink({ href: "/pricing" }, TARGETS, null).open).toBeNull();
  });

  test("a link that has the post's id is about that post, whatever its address says", () => {
    const byId = (href: string, postId: string) => describeLink({ href, postId }, TARGETS, SITE);
    const setup = { title: "OBS setup guide", note: null, open: "https://site.test/guides/obs-setup#audio" };
    expect(byId("/guides/old-name#audio", "obs")).toEqual(setup);
    expect(byId("https://site.test/guides/old-name#audio", "obs")).toEqual(setup);
    expect(byId("/guides/obs-setup", "clips")).toEqual({ title: "Clip tips", note: "Not live yet", open: null });
    // Not in the list: archived, or in the trash.
    expect(byId("/guides/obs-setup", "gone").title).toBe("OBS setup guide");
  });

  test("an address that can't be read never breaks the bar", () => {
    expect(describe("javascript:alert(1)")).toMatchObject({ open: null });
    expect(describe("mailto:100%@example.com").title).toBe("100%@example.com");
  });
});

test("the address of a link is the one its post has now, when that is live", () => {
  expect(currentHref({ href: "/guides/old?a=1#audio", postId: "obs" }, TARGETS)).toBe("/guides/obs-setup?a=1#audio");
  expect(currentHref({ href: "/blog/old", postId: "clips" }, TARGETS)).toBe("/blog/old");
  expect(currentHref({ href: "/blog/old" }, TARGETS)).toBe("/blog/old");
});

test("a typed address knows the post that lives there", () => {
  expect(linkToAddress("/guides/obs-setup#audio", TARGETS)).toEqual({ href: "/guides/obs-setup#audio", postId: "obs" });
  expect(linkToAddress("#set-up-audio", TARGETS).postId).toBeUndefined();
  expect(linkToAddress("https://obsproject.com/", TARGETS).postId).toBeUndefined();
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
