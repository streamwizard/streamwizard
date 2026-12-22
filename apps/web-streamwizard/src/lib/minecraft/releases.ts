import { unstable_cache } from "next/cache";
import { z } from "zod";
import { CHALLENGES_REPO, challengeTagPrefix, cmsTags, isValidSlug } from "@repo/cms";
import { env } from "@/lib/env";

// Server-only. The newest jar of a Minecraft challenge, from the GitHub
// releases of CHALLENGES_REPO (tagged `<release_slug>/v<version>`, one .jar
// each). The whole release list is cached once for every challenge, so the
// unauthenticated limit (60 requests an hour) is never close. A challenge
// without a release yet is normal: it reads as null.

export interface ChallengeRelease {
  /** "1.2.0": the tag without the "<slug>/v" prefix. */
  version: string;
  /** "random-letter-blocks/v1.2.0". */
  tag: string;
  prerelease: boolean;
  /** ISO timestamp. */
  publishedAt: string;
  /** The release page on GitHub. */
  htmlUrl: string;
  jar: { name: string; url: string; size: number };
}

export const CHALLENGE_RELEASES_TAG = cmsTags.challengeReleases;

// How long a fetched release list is reused. Short, so a new release shows up
// within minutes without anything pinging the site: at most 6 calls an hour
// per server, well under GitHub's 60 without a token.
const CACHE_SECONDS = 600;
const API_URL = `https://api.github.com/repos/${CHALLENGES_REPO}/releases?per_page=100`;
const TIMEOUT_MS = 10_000;
// What may follow "<slug>/v": a plain version, never another path segment.
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

const httpsUrl = z.url({ protocol: /^https$/ });

// Only the fields used here: zod drops the rest, which keeps the cached
// entry small (release notes can be long).
const assetSchema = z.object({
  name: z.string(),
  browser_download_url: httpsUrl,
  size: z.number().int().nonnegative(),
});

const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  published_at: z.string().nullable(),
  created_at: z.string(),
  html_url: httpsUrl,
  assets: z.array(z.unknown()),
});

type GitHubAsset = z.infer<typeof assetSchema>;
type GitHubRelease = Omit<z.infer<typeof releaseSchema>, "assets"> & { assets: GitHubAsset[] };

/** Every release in `value` that parses; anything else is dropped one by one. */
function parseReleases(value: unknown): GitHubRelease[] {
  const list = z.array(z.unknown()).safeParse(value);
  if (!list.success) return [];
  const releases: GitHubRelease[] = [];
  for (const item of list.data) {
    const parsed = releaseSchema.safeParse(item);
    if (!parsed.success) continue;
    // Keep only well-formed assets so the cache holds nothing else.
    const assets = parsed.data.assets.flatMap((a) => {
      const asset = assetSchema.safeParse(a);
      return asset.success ? [asset.data] : [];
    });
    releases.push({ ...parsed.data, assets });
  }
  return releases;
}

function releaseTime(release: GitHubRelease): number {
  const time = Date.parse(release.published_at ?? release.created_at);
  return Number.isNaN(time) ? 0 : time;
}

function toChallengeRelease(release: GitHubRelease, prefix: string): ChallengeRelease | null {
  if (release.draft || !release.tag_name.startsWith(prefix)) return null;
  const version = release.tag_name.slice(prefix.length);
  if (!VERSION.test(version)) return null;
  const jar = release.assets.find((a) => a.name.toLowerCase().endsWith(".jar"));
  if (!jar) return null;
  return {
    version,
    tag: release.tag_name,
    prerelease: release.prerelease,
    publishedAt: release.published_at ?? release.created_at,
    htmlUrl: release.html_url,
    jar: { name: jar.name, url: jar.browser_download_url, size: jar.size },
  };
}

/**
 * Pure: the newest non-draft stable release for the slug with a .jar asset,
 * else the newest prerelease with one, else null. Other slugs' tags are
 * ignored ("foo/v" never matches "foo-bar/v1").
 */
export function pickChallengeRelease(releases: unknown, releaseSlug: string): ChallengeRelease | null {
  if (!isValidSlug(releaseSlug)) return null;
  const prefix = challengeTagPrefix(releaseSlug);
  const candidates = parseReleases(releases)
    .sort((a, b) => releaseTime(b) - releaseTime(a))
    .map((r) => toChallengeRelease(r, prefix))
    .filter((r): r is ChallengeRelease => r !== null);
  return candidates.find((r) => !r.prerelease) ?? candidates[0] ?? null;
}

async function fetchReleases(): Promise<GitHubRelease[]> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "streamwizard-web",
  };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  const res = await fetch(API_URL, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GitHub releases: ${res.status} ${res.statusText}`);
  const body: unknown = await res.json();
  if (!Array.isArray(body)) throw new Error("GitHub releases: response is not a list");
  return parseReleases(body);
}

// Throws on failure so a failed fetch is not cached; the caller
// turns it into null.
const getAllReleases = unstable_cache(fetchReleases, ["minecraft-challenge-releases"], {
  tags: [cmsTags.all, CHALLENGE_RELEASES_TAG],
  revalidate: CACHE_SECONDS,
});

/** The release to offer for download, or null (no release yet, or GitHub failed). Never throws. */
export async function getChallengeRelease(releaseSlug: string): Promise<ChallengeRelease | null> {
  if (!isValidSlug(releaseSlug)) return null;
  try {
    return pickChallengeRelease(await getAllReleases(), releaseSlug);
  } catch (error) {
    console.warn("[challenge-releases] fetch failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

export { challengeReleasesUrl } from "@repo/cms";
