import { describe, expect, it } from "bun:test";
import { fetchChallengeReadme, MAX_README_BYTES } from "./challenge-readme";

const README = `# Minecraft, but blocks are letters

## Commands

| Command | What it does |
| --- | --- |
| \`/challenge start\` | Starts a round. |

## Settings

### round

| Setting | Default | What it does | config.yml |
| --- | --- | --- | --- |
| \`play-seconds\` | \`60\` | How long a round lasts. | \`round.play-seconds\` |
`;

/** A fetch that records the URL it was asked for and answers with `response`. */
function fakeFetch(response: () => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return response();
  }) as typeof fetch;
  return { fetcher, calls };
}

describe("fetchChallengeReadme", () => {
  it("fetches only the README on main and reads it", async () => {
    const { fetcher, calls } = fakeFetch(() => new Response(README));
    const result = await fetchChallengeReadme("paper", "random-letter-blocks", fetcher);
    expect(calls.map((call) => call.url)).toEqual([
      "https://raw.githubusercontent.com/streamwizard/minecraft-challenges/main/plugins/random-letter-blocks/README.md",
    ]);
    expect(calls[0]?.init).toMatchObject({ cache: "no-store", redirect: "error" });
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({
      ok: true,
      readme: {
        commands: [{ command: "/challenge start", description: "Starts a round." }],
        settings: [
          {
            category: "round",
            name: "play-seconds",
            default: "60",
            description: "How long a round lasts.",
            config_key: "round.play-seconds",
          },
        ],
      },
    });
  });

  it("names the folder it looked in when there is no README", async () => {
    const { fetcher, calls } = fakeFetch(() => new Response("404: Not Found", { status: 404 }));
    expect(await fetchChallengeReadme("fabric", "speed-mod", fetcher)).toEqual({
      ok: false,
      error: "No README found at mods/speed-mod/README.md on main.",
    });
    expect(calls[0]?.url).toContain("/main/mods/speed-mod/README.md");
  });

  it("refuses other statuses", async () => {
    const { fetcher } = fakeFetch(() => new Response("nope", { status: 500 }));
    expect(await fetchChallengeReadme("paper", "x", fetcher)).toEqual({
      ok: false,
      error: "GitHub answered 500. Try again in a minute.",
    });
  });

  it("refuses a README over 200 KB, with or without a length header", async () => {
    const big = "x".repeat(MAX_README_BYTES + 1);
    const tooBig = { ok: false as const, error: "That README is over 200 KB, too big to import." };
    expect(await fetchChallengeReadme("paper", "x", fakeFetch(() => new Response(big)).fetcher)).toEqual(tooBig);
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
        for (let i = 0; i < 4; i++) controller.enqueue(chunk);
        controller.close();
      },
    });
    expect(await fetchChallengeReadme("paper", "x", fakeFetch(() => new Response(streamed)).fetcher)).toEqual(tooBig);
  });

  it("explains a timeout or a network failure", async () => {
    const timeout = fakeFetch(() => Promise.reject(new DOMException("timed out", "TimeoutError")));
    expect(await fetchChallengeReadme("paper", "x", timeout.fetcher)).toEqual({
      ok: false,
      error: "GitHub took too long to answer. Try again?",
    });
    const offline = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
    expect(await fetchChallengeReadme("paper", "x", offline.fetcher)).toEqual({
      ok: false,
      error: "Couldn't reach GitHub. Try again in a minute.",
    });
  });
});
