import { describe, expect, it } from "bun:test";
import { challengeReleasesUrl, pickChallengeRelease } from "@/lib/minecraft/releases";

const SLUG = "random-letter-blocks";

// The fields GitHub's GET /repos/{owner}/{repo}/releases returns that matter here.
function release(
  tag: string,
  publishedAt: string,
  opts: { prerelease?: boolean; draft?: boolean; assets?: { name: string; size?: number }[] } = {},
) {
  const assets = opts.assets ?? [{ name: `${tag.split("/")[0]}-${tag.split("/v")[1]}.jar` }];
  return {
    id: Math.floor(Math.random() * 1e6),
    tag_name: tag,
    name: tag,
    body: "Release notes",
    draft: opts.draft ?? false,
    prerelease: opts.prerelease ?? false,
    created_at: publishedAt,
    published_at: opts.draft ? null : publishedAt,
    html_url: `https://github.com/streamwizard/minecraft-challenges/releases/tag/${encodeURIComponent(tag)}`,
    assets: assets.map((a) => ({
      name: a.name,
      size: a.size ?? 12345,
      content_type: "application/java-archive",
      browser_download_url: `https://github.com/streamwizard/minecraft-challenges/releases/download/${encodeURIComponent(tag)}/${a.name}`,
    })),
  };
}

describe("pickChallengeRelease", () => {
  it("returns the newest stable release with its jar", () => {
    const picked = pickChallengeRelease(
      [
        release(`${SLUG}/v1.0.0`, "2026-10-01T10:00:00Z"),
        release(`${SLUG}/v1.2.0`, "2026-12-01T10:00:00Z", { assets: [{ name: "random-letter-blocks-1.2.0.jar", size: 999 }] }),
        release(`${SLUG}/v1.1.0`, "2026-11-01T10:00:00Z"),
      ],
      SLUG,
    );
    expect(picked).toEqual({
      version: "1.2.0",
      tag: `${SLUG}/v1.2.0`,
      prerelease: false,
      publishedAt: "2026-12-01T10:00:00Z",
      htmlUrl: "https://github.com/streamwizard/minecraft-challenges/releases/tag/random-letter-blocks%2Fv1.2.0",
      jar: {
        name: "random-letter-blocks-1.2.0.jar",
        url: "https://github.com/streamwizard/minecraft-challenges/releases/download/random-letter-blocks%2Fv1.2.0/random-letter-blocks-1.2.0.jar",
        size: 999,
      },
    });
  });

  it("prefers a stable release over a newer prerelease", () => {
    const picked = pickChallengeRelease(
      [
        release(`${SLUG}/v2.0.0-beta.1`, "2026-12-10T10:00:00Z", { prerelease: true }),
        release(`${SLUG}/v1.0.0`, "2026-10-01T10:00:00Z"),
      ],
      SLUG,
    );
    expect(picked?.version).toBe("1.0.0");
    expect(picked?.prerelease).toBe(false);
  });

  it("uses the newest prerelease when there is no stable one", () => {
    const picked = pickChallengeRelease(
      [
        release(`${SLUG}/v0.1.0-beta.1`, "2026-11-01T10:00:00Z", { prerelease: true }),
        release(`${SLUG}/v0.1.0-beta.2`, "2026-12-01T10:00:00Z", { prerelease: true }),
      ],
      SLUG,
    );
    expect(picked?.version).toBe("0.1.0-beta.2");
    expect(picked?.prerelease).toBe(true);
  });

  it("skips drafts", () => {
    const picked = pickChallengeRelease(
      [release(`${SLUG}/v1.1.0`, "2026-12-01T10:00:00Z", { draft: true }), release(`${SLUG}/v1.0.0`, "2026-10-01T10:00:00Z")],
      SLUG,
    );
    expect(picked?.version).toBe("1.0.0");
  });

  it("ignores other slugs, including ones that share a prefix", () => {
    const releases = [
      release("random-letter-blocks-hard/v9.0.0", "2026-12-15T10:00:00Z"),
      release("other-challenge/v3.0.0", "2026-12-14T10:00:00Z"),
      release(`${SLUG}/v1.0.0`, "2026-10-01T10:00:00Z"),
    ];
    expect(pickChallengeRelease(releases, SLUG)?.tag).toBe(`${SLUG}/v1.0.0`);
    expect(pickChallengeRelease(releases, "random-letter")).toBeNull();
    expect(pickChallengeRelease(releases, "random-letter-blocks-hard")?.version).toBe("9.0.0");
  });

  it("skips a release without a jar and finds the jar among other assets", () => {
    const picked = pickChallengeRelease(
      [
        release(`${SLUG}/v1.1.0`, "2026-12-01T10:00:00Z", { assets: [{ name: "notes.txt" }] }),
        release(`${SLUG}/v1.0.0`, "2026-10-01T10:00:00Z", {
          assets: [{ name: "sources.zip" }, { name: "Random-Letter-Blocks-1.0.0.JAR" }],
        }),
      ],
      SLUG,
    );
    expect(picked?.version).toBe("1.0.0");
    expect(picked?.jar.name).toBe("Random-Letter-Blocks-1.0.0.JAR");
  });

  it("falls back to created_at when published_at is missing", () => {
    const old = release(`${SLUG}/v1.0.0`, "2026-10-01T10:00:00Z");
    const newer = { ...release(`${SLUG}/v1.1.0`, "2026-12-01T10:00:00Z"), published_at: null };
    const picked = pickChallengeRelease([old, newer], SLUG);
    expect(picked?.version).toBe("1.1.0");
    expect(picked?.publishedAt).toBe("2026-12-01T10:00:00Z");
  });

  it("parses the version from the tag and rejects odd ones", () => {
    expect(pickChallengeRelease([release(`${SLUG}/v1.2.3+build.4`, "2026-12-01T10:00:00Z")], SLUG)?.version).toBe(
      "1.2.3+build.4",
    );
    expect(pickChallengeRelease([release(`${SLUG}/v`, "2026-12-01T10:00:00Z", { assets: [{ name: "a.jar" }] })], SLUG)).toBeNull();
    expect(
      pickChallengeRelease([release(`${SLUG}/vx/1.0.0`, "2026-12-01T10:00:00Z", { assets: [{ name: "a.jar" }] })], SLUG),
    ).toBeNull();
  });

  it("returns null for no releases, junk input and invalid slugs", () => {
    expect(pickChallengeRelease([], SLUG)).toBeNull();
    expect(pickChallengeRelease(null, SLUG)).toBeNull();
    expect(pickChallengeRelease({ message: "API rate limit exceeded" }, SLUG)).toBeNull();
    expect(pickChallengeRelease("nope", SLUG)).toBeNull();
    expect(pickChallengeRelease([null, 42, { tag_name: `${SLUG}/v1.0.0` }], SLUG)).toBeNull();
    const ok = release(`${SLUG}/v1.0.0`, "2026-10-01T10:00:00Z");
    expect(pickChallengeRelease([{ junk: true }, ok], SLUG)?.version).toBe("1.0.0");
    expect(pickChallengeRelease([ok], "")).toBeNull();
    expect(pickChallengeRelease([ok], "Random Letter Blocks")).toBeNull();
    expect(pickChallengeRelease([ok], "../etc")).toBeNull();
  });

  it("drops assets with a non-https download url", () => {
    const bad = release(`${SLUG}/v1.0.0`, "2026-10-01T10:00:00Z");
    bad.assets[0]!.browser_download_url = "javascript:alert(1)";
    expect(pickChallengeRelease([bad], SLUG)).toBeNull();
  });
});

describe("challengeReleasesUrl", () => {
  it("links to the slug's releases", () => {
    expect(challengeReleasesUrl(SLUG)).toBe(
      "https://github.com/streamwizard/minecraft-challenges/releases?q=random-letter-blocks&expanded=true",
    );
  });

  it("encodes the query", () => {
    expect(challengeReleasesUrl("a b&c")).toBe(
      "https://github.com/streamwizard/minecraft-challenges/releases?q=a%20b%26c&expanded=true",
    );
  });
});
