import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { fetchServerVersion, isOtherVersion } from "./server-version";

let fetchSpy: ReturnType<typeof spyOn>;
const answer = (reply: () => Promise<Response>) => {
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((() => reply()) as unknown as typeof fetch);
};

afterEach(() => {
  fetchSpy?.mockRestore();
});

describe("fetchServerVersion", () => {
  test("gives the server's build", async () => {
    answer(async () => Response.json({ version: "build-2" }));
    expect(await fetchServerVersion("/api/version")).toBe("build-2");
  });

  test("gives null when the server can't say", async () => {
    const replies: (() => Promise<Response>)[] = [
      async () => Response.json({ error: "Unauthorized" }, { status: 401 }),
      async () => new Response("<html>Bad gateway</html>", { status: 502 }),
      async () => new Response("<html>Sign in</html>"),
      async () => Response.json({ version: null }),
      async () => Response.json({ version: "" }),
      () => Promise.reject(new TypeError("Failed to fetch")),
    ];
    for (const reply of replies) {
      answer(reply);
      expect(await fetchServerVersion("/api/version")).toBeNull();
      fetchSpy.mockRestore();
    }
  });
});

describe("isOtherVersion", () => {
  test("is true only when both builds are known and differ", () => {
    expect(isOtherVersion("build-1", "build-2")).toBe(true);
    expect(isOtherVersion("build-1", "build-1")).toBe(false);
    expect(isOtherVersion("build-1", null)).toBe(false);
    expect(isOtherVersion("build-1", undefined)).toBe(false);
    expect(isOtherVersion(undefined, "build-2")).toBe(false);
    expect(isOtherVersion("", "build-2")).toBe(false);
  });
});
