import { describe, expect, it } from "bun:test";
import { createYouTubeApi, YouTubeApiError, YouTubeAuthError } from "@/modules/social-stats/youtube/client";

const CREDENTIALS = { clientId: "client", clientSecret: "secret", refreshToken: "refresh" };

type Handler = (url: URL, init?: RequestInit) => Response;

function fakeFetch(handler: Handler) {
  const calls: { url: URL; init?: RequestInit }[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fn, calls };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

function tokenThen(handler: Handler): Handler {
  return (url, init) => (url.host === "oauth2.googleapis.com" ? json({ access_token: "access-1", expires_in: 3599 }) : handler(url, init));
}

describe("createYouTubeApi", () => {
  it("trades the refresh token once and sends the access token on every call", async () => {
    const f = fakeFetch(tokenThen(() => json({ items: [] })));
    const api = createYouTubeApi(CREDENTIALS, f.fn);
    await api.getChannel();
    await api.getVideos(["a"]);

    const tokenCalls = f.calls.filter((c) => c.url.host === "oauth2.googleapis.com");
    expect(tokenCalls).toHaveLength(1);
    expect(String(tokenCalls[0]!.init?.body)).toContain("grant_type=refresh_token");
    const apiCalls = f.calls.filter((c) => c.url.host !== "oauth2.googleapis.com");
    expect(apiCalls.map((c) => new Headers(c.init?.headers).get("Authorization"))).toEqual(["Bearer access-1", "Bearer access-1"]);
  });

  it("turns string counts into numbers", async () => {
    const f = fakeFetch(
      tokenThen(() =>
        json({
          items: [
            {
              id: "UCsw",
              snippet: { title: "StreamWizard", description: "dropped" },
              statistics: { viewCount: "5000", subscriberCount: "321", hiddenSubscriberCount: false, videoCount: "2" },
              contentDetails: { relatedPlaylists: { uploads: "UUsw" } },
            },
          ],
        }),
      ),
    );
    const channel = await createYouTubeApi(CREDENTIALS, f.fn).getChannel();
    expect(channel?.statistics).toEqual({ viewCount: 5000, subscriberCount: 321, hiddenSubscriberCount: false, videoCount: 2 });
  });

  it("follows upload pages until there is no next page", async () => {
    const f = fakeFetch(
      tokenThen((url) =>
        url.searchParams.get("pageToken") === "p2"
          ? json({ items: [{ contentDetails: { videoId: "v3" } }] })
          : json({ nextPageToken: "p2", items: [{ contentDetails: { videoId: "v1" } }, { contentDetails: { videoId: "v2" } }] }),
      ),
    );
    expect(await createYouTubeApi(CREDENTIALS, f.fn).listUploadIds("UUsw")).toEqual(["v1", "v2", "v3"]);
  });

  it("asks for videos 50 at a time", async () => {
    const f = fakeFetch(tokenThen(() => json({ items: [] })));
    const ids = Array.from({ length: 120 }, (_, i) => `v${i}`);
    await createYouTubeApi(CREDENTIALS, f.fn).getVideos(ids);
    const sizes = f.calls.filter((c) => c.url.pathname.endsWith("/videos")).map((c) => c.url.searchParams.get("id")!.split(",").length);
    expect(sizes).toEqual([50, 50, 20]);
  });

  it("says the refresh token needs replacing when Google refuses it", async () => {
    const f = fakeFetch(() => json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400));
    await expect(createYouTubeApi(CREDENTIALS, f.fn).getChannel()).rejects.toBeInstanceOf(YouTubeAuthError);
  });

  it("reports an API error by endpoint and status only", async () => {
    const f = fakeFetch(tokenThen(() => json({ error: { message: "quota" } }, 403)));
    const error = await createYouTubeApi(CREDENTIALS, f.fn).report({ startDate: "2026-12-01", endDate: "2026-12-15", metrics: ["views"], dimensions: ["day"] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(YouTubeApiError);
    expect((error as Error).message).toBe("YouTube reports answered 403");
  });
});
