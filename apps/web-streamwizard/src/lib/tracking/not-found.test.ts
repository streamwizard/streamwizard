import { describe, expect, test } from "bun:test";
import { describeNotFound } from "./not-found";

const href = "https://streamwizard.org/guides/gone?utm_source=x";

describe("describeNotFound", () => {
  test("a typed URL or bookmark is direct", () => {
    expect(describeNotFound({ href, referrer: "", fullLoad: true, previousPath: null })).toEqual({
      path: "/guides/gone",
      source: "direct",
      referrer_host: null,
      referrer_path: null,
      navigation: "load",
    });
  });

  test("a link on one of our own sites keeps the page it was on", () => {
    const props = describeNotFound({
      href,
      referrer: "https://docs.streamwizard.org/irl/setup?x=1",
      fullLoad: true,
      previousPath: null,
    });
    expect(props).toMatchObject({ source: "internal", referrer_host: "docs.streamwizard.org", referrer_path: "/irl/setup" });
  });

  test("another site gives only its host", () => {
    const props = describeNotFound({
      href,
      referrer: "https://www.reddit.com/r/Twitch/comments/abc",
      fullLoad: true,
      previousPath: null,
    });
    expect(props).toMatchObject({ source: "external", referrer_host: "www.reddit.com", referrer_path: null });
  });

  test("a lookalike domain is not ours", () => {
    const props = describeNotFound({ href, referrer: "https://evilstreamwizard.org/", fullLoad: true, previousPath: null });
    expect(props.source).toBe("external");
  });

  test("a click inside the app uses the previous path, not the stale referrer", () => {
    const props = describeNotFound({
      href,
      referrer: "https://www.google.com/",
      fullLoad: false,
      previousPath: "/blog/some-post",
    });
    expect(props).toEqual({
      path: "/guides/gone",
      source: "internal",
      referrer_host: "streamwizard.org",
      referrer_path: "/blog/some-post",
      navigation: "client",
    });
  });

  test("an unreadable referrer counts as direct", () => {
    expect(describeNotFound({ href, referrer: "not a url", fullLoad: true, previousPath: null }).source).toBe("direct");
  });

  test("long paths are cut", () => {
    const long = `https://streamwizard.org/${"a".repeat(500)}`;
    expect(describeNotFound({ href: long, referrer: "", fullLoad: true, previousPath: null }).path).toHaveLength(200);
  });
});
